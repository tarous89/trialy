import { requireScreened } from '../exchange/file-screening.js'
import { randomUUID } from 'node:crypto'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { fail, forbidden, invalid, notFound } from '../db/errors.js'
import { uuid } from '../home/input.js'
import { audit, scoped, string, type Scope, type Json } from './scope.js'

const MAX = 25 * 1024 * 1024
export const PART = 1024 * 1024
const types = new Set([
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/tiff',
  ...['wordprocessingml.document', 'presentationml.presentation', 'spreadsheetml.sheet'].map(
    (s) => 'application/vnd.openxmlformats-officedocument.' + s,
  ),
])
const meta = `v.id as "versionId",d.id as "documentId",d.id,d.name,d.name as title,d.folder,d.controls,b.filename,b.mime,b.size,
  v.ai_readable as "aiReadable",v.extraction,v.recognized_by as "recognizedBy",v.created_at as "createdAt"`
const from = `from platform.document_versions v join platform.documents d on d.id=v.document_id
  join platform.blobs b on b.id=v.blob_id`
function access(s: Scope, write: boolean) {
  if (
    !s.access.orgRole ||
    (s.access.assistant && (s.access.assistant.data === 'blocked' || (write && s.access.assistant.data !== 'edit')))
  )
    forbidden()
  if (s.app && !(write ? ['write'] : ['read', 'write']).includes(s.manifest.documents))
    forbidden('Document access is not declared')
  return (
    '{' +
    [...s.access.tables]
      .filter(([id, level]) => (!write || level === 'edit') && !s.catalog.tables.get(id)?.archived)
      .map(([id]) => id)
      .join(',') +
    '}'
  )
}
async function version(s: Scope, id: unknown, write = false) {
  const [v] = await s.tx.unsafe(
    `select ${meta},b.id as blob ${from} where v.id=$1 and platform.document_visible(v.id,$2::uuid[],$3)`,
    [uuid(id, 'versionId'), access(s, write), write],
  )
  if (!v) return notFound('Document unavailable')
  return v
}

export async function upload(c: Context, i: Json, bytes?: Buffer) {
  return scoped(c, true, async (s) => {
    access(s, true)
    const { tx, user, app, workspaceId: w } = s
    if (i.action === 'begin') {
      const size = i.size,
        name = string(i.name, 240, 'file name')
      if (!Number.isInteger(size) || size <= 0 || size > MAX || !types.has(i.mime))
        return invalid('Choose a supported file of up to 25 MiB')
      const uploadId = randomUUID()
      await tx.unsafe('select platform.claim_storage($1)', [size])
      await tx.unsafe(
        `insert into platform.blobs(workspace_id,id,user_id,app_id,version_id,filename,mime,ai_readable,size)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [w, uploadId, user, app, s.version, name, i.mime, i.aiReadable === true, size],
      )
      return { uploadId, partSize: PART }
    }
    const id = uuid(i.uploadId, 'uploadId')
    const [b] = await tx.unsafe(
      `select * from platform.blobs where id=$1 and user_id=$2 and app_id is not distinct from $3
      and version_id is not distinct from $4 and not committed and created_at>now()-interval '1 hour' for update`,
      [id, user, app, s.version],
    )
    if (!b) return notFound('Upload unavailable')
    if (i.action === 'abort') {
      await tx.unsafe('delete from platform.blobs where id=$1', [id])
      await tx.unsafe('select platform.claim_storage(-$1::bigint)', [b.size])
      return { cancelled: true }
    }
    if (i.action === 'part') {
      if (
        !bytes ||
        !bytes.length ||
        bytes.length > PART ||
        i.offset !== b.received ||
        i.offset + bytes.length > Number(b.size)
      )
        return invalid('Invalid part or offset')
      await tx.unsafe('insert into platform.blob_parts(workspace_id,blob_id,start_at,bytes) values($1,$2,$3,$4)', [
        w,
        id,
        i.offset,
        bytes,
      ])
      await tx.unsafe('update platform.blobs set received=received+$2 where id=$1', [id, bytes.length])
      return { received: i.offset + bytes.length }
    }
    if (i.action !== 'finish' || b.size !== b.received) return invalid('Upload incomplete')
    const parts=await tx.unsafe('select bytes from platform.blob_parts where blob_id=$1 order by start_at',[id])
    requireScreened({filename:String(b.filename),mime:String(b.mime),bytes:Buffer.concat(parts.map(p=>p.bytes as Buffer))},MAX)
    const doc = i.previousVersionId ? await version(s, i.previousVersionId, true) : null
    const documentId = doc?.documentId ?? randomUUID(),
      versionId = randomUUID()
    if (!doc)
      await tx.unsafe('insert into platform.documents(workspace_id,id,app_id,name,folder) values($1,$2,$3,$4,$5)', [
        w,
        documentId,
        app,
        b.filename,
        i.folder ? string(i.folder, 200, 'folder') : null,
      ])
    await tx.unsafe('update platform.blobs set committed=true where id=$1', [id])
    await tx.unsafe(
      `insert into platform.document_versions(workspace_id,id,document_id,blob_id,ai_readable,author)
      values($1,$2,$3,$4,$5,$6)`,
      [w, versionId, documentId, id, b.ai_readable, user],
    )
    const result = await tx.unsafe(
      `update platform.documents set current_version=$2 where id=$1 and current_version is not distinct from $3 returning id`,
      [documentId, versionId, doc?.versionId ?? null],
    )
    if (!result.length) return fail(409, 'stale_version', 'The current document changed')
    await audit(s, 'document.upload', { documentId, documentVersion: versionId, size: b.size })
    return { documentId, versionId, name: b.filename, size: b.size, extraction: 'pending' }
  })
}

export async function documentPart(c: Context, id: string, offset: number) {
  return scoped(c, false, async (s) => {
    const v = await version(s, id)
    const [part] = await s.tx.unsafe('select bytes from platform.blob_parts where blob_id=$1 and start_at=$2', [
      v.blob,
      offset,
    ])
    if (!part) return notFound()
    return { bytes: part.bytes as Buffer, size: Number(v.size), filename: String(v.filename), mime: String(v.mime) }
  })
}

export async function documents(c: Context, i: Json): Promise<Json> {
  const action = i.action ?? 'list'
  const write = ['store_text', 'controls', 'archive'].includes(action)
  if (action === 'get_original') {
    const id = uuid(i.versionId, 'versionId')
    const first = await documentPart(c, id, 0)
    if ((!first.mime.startsWith('image/') && first.mime !== 'application/pdf') || first.size > 8 * 1024 * 1024)
      return { message: 'Please attach this file in the conversation.' }
    const parts = [first.bytes]
    for (let n = first.bytes.length; n < first.size;) {
      const next = await documentPart(c, id, n)
      parts.push(next.bytes)
      n += next.bytes.length
    }
    return { mime: first.mime, name: first.filename, base64: Buffer.concat(parts).toString('base64') }
  }
  return scoped(c, write || action === 'confirm_read', async (s) => {
    const { tx } = s,
      allowed = access(s, write)
    const limit = Number.isInteger(i.limit) ? Math.max(1, Math.min(200, i.limit)) : 50
    const offset = Number.isSafeInteger(i.offset) ? Math.max(0, i.offset) : 0
    if (action === 'list') {
      const rows = await tx.unsafe(
        `select ${meta} ${from} where d.current_version=v.id and platform.document_visible(v.id,$1::uuid[],false)
        order by v.created_at desc,v.id limit $2 offset $3`,
        [allowed, limit, offset],
      )
      return { documents: rows, rows }
    }
    const v = action === 'search' && !i.versionId ? null : await version(s, i.versionId, write)
    if (action === 'confirm_read') {
      await tx.unsafe(
        'insert into platform.document_confirmations(workspace_id,version_id,user_id) values($1,$2,$3) on conflict do nothing',
        [s.workspaceId, v!.versionId, s.user],
      )
      await audit(s, 'document.read', { documentVersion: i.versionId })
      return { confirmed: true }
    }
    if (action === 'archive' || action === 'controls') {
      if (i.aiReadable !== undefined) {
        if (s.access.assistant) forbidden()
        if (typeof i.aiReadable !== 'boolean') invalid('Invalid AI setting')
        await tx.unsafe('update platform.document_versions set ai_readable=$2 where id=$1', [i.versionId, i.aiReadable])
      }
      const controls = Object.fromEntries(
        ['reviewState', 'reviewer', 'expiry']
          .filter((k) => i[k] !== undefined)
          .map((k) => [k, i[k] === null ? null : string(i[k], 150, k)]),
      )
      await tx.unsafe('update platform.documents set archived=$2,controls=controls||$3::jsonb where id=$1', [
        v!.documentId,
        action === 'archive',
        JSON.stringify(controls),
      ])
      await audit(s, 'document.' + action, { documentVersion: i.versionId, aiReadable: i.aiReadable })
      return { saved: true }
    }
    if (action === 'store_text') {
      if (!s.access.assistant) forbidden()
      if (
        !Array.isArray(i.pages) ||
        !i.pages.length ||
        i.pages.length > 1000 ||
        Buffer.byteLength(JSON.stringify(i.pages)) > 4194304
      )
        invalid('Invalid pages')
      const rows = i.pages.map((p: Json) => ({
        page: Number.isInteger(p.page) && p.page > 0 ? p.page : invalid('Invalid page'),
        content: string(p.text, 100000, 'text'),
      }))
      const changed = await tx.unsafe(
        "update platform.document_versions set extraction='assistant', recognized_by=$2 where id=$1 and extraction='no_text' returning id",
        [i.versionId, s.session.principal],
      )
      if (!changed.length) return fail(409, 'text_exists', 'Only a document without readable text can be transcribed')
      await tx.unsafe(
        `insert into platform.document_text select $1,$2,page,content from jsonb_to_recordset($3::jsonb) as p(page int,content text)`,
        [s.workspaceId, i.versionId, JSON.stringify(rows)],
      )
      await audit(s, 'document.store_text', { documentVersion: i.versionId, pages: rows.length })
      return { source: 'assistant' }
    }
    if (v && v.extraction === 'no_text')
      return fail(
        409,
        'text_unavailable',
        'This file is scanned or an image. Read it, recognise the text, use documents store_text and repeat the request.',
      )
    if (action === 'search') {
      const rows = await tx.unsafe(
        `select ${meta},p.page,ts_headline('simple',p.content,q) as snippet ${from}
        join platform.document_text p on p.version_id=v.id cross join plainto_tsquery('simple',$2) q
        where platform.document_visible(v.id,$1::uuid[],false) and (case when $3::uuid is null then d.current_version=v.id else v.id=$3 end)
        and p.terms @@ q order by v.created_at desc,p.page limit $4 offset $5`,
        [allowed, string(i.query ?? i.q, 500, 'query'), v?.versionId ?? null, limit, offset],
      )
      return { results: rows, matches: rows, documents: rows }
    }
    const source = v?.extraction === 'assistant' ? 'assistant' : 'server'
    if (action === 'quote') {
      const [hit] = await tx.unsafe(
        'select page from platform.document_text where version_id=$1 and strpos(content,$2)>0 and ($3::int is null or page=$3) order by page limit 1',
        [i.versionId, string(i.quote, 4000, 'quote'), i.page ?? null],
      )
      return { matched: !!hit, verified: !!hit, page: hit?.page, source }
    }
    if (action !== 'text') return invalid('Unknown document action')
    const rows = await tx.unsafe(
      `select page,content as text from platform.document_text where version_id=$1 order by page limit 2 offset $2`,
      [i.versionId, offset],
    )
    return { pages: rows, text: rows.map((r) => r.text).join('\n'), source, extraction: v?.extraction }
  })
}
define({
  documents: { scope: 'workspace', write: true, run: documents },
  begin_document_upload: {
    scope: 'workspace',
    website: true,
    write: true,
    run: (c, i) => upload(c, { ...i, action: 'begin' }),
  },
  preview_document_upload: {
    scope: 'workspace',
    website: true,
    write: true,
    run: (c, i) => upload(c, { ...i, action: 'finish' }),
  },
  abort_document_upload: {
    scope: 'workspace',
    website: true,
    write: true,
    run: (c, i) => upload(c, { ...i, action: 'abort' }),
  },
})
