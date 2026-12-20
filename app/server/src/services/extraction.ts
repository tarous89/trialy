import { randomUUID } from 'node:crypto'
import type { Database } from '../db/database.js'
import { workerTx } from './scope.js'

type Page = { page: number; content: string }
async function extract(bytes: Buffer, mime: string) {
  const pages: Page[] = []
  function add(text: string, page = pages.length + 1) {
    const value = text.replaceAll('\0', '').trim()
    if (!value) return
    // Keep individual tsvectors below PostgreSQL's 1 MiB limit.
    for (let i = 0; i < value.length; i += 32000)
      pages.push({ page: Math.max(page, (pages.at(-1)?.page ?? 0) + 1), content: value.slice(i, i + 32000) })
  }
  if (mime.startsWith('text/') || mime === 'application/json')
    add(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  else if (mime === 'application/pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true })
    try {
      const pdf = await task.promise
      for (let page = 1; page <= pdf.numPages; page++) {
        const p = await pdf.getPage(page)
        const content = await p.getTextContent()
        add(content.items.map((item) => ('str' in item ? item.str : '')).join(' '), page)
        p.cleanup()
      }
    } finally {
      await task.destroy()
    }
  } else if (mime.includes('wordprocessingml')) {
    const mammoth = await import('mammoth')
    add((await mammoth.extractRawText({ buffer: bytes })).value)
  } else if (mime.includes('presentationml') || mime.includes('spreadsheetml')) {
    const zip = await (await import('jszip')).default.loadAsync(bytes)
    const paths = Object.keys(zip.files).filter((p) =>
      /^(ppt\/slides\/slide\d+|xl\/(sharedStrings|worksheets\/sheet\d+))\.xml$/.test(p),
    )
    for (const path of paths.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
      const xml = await zip.files[path].async('string')
      add(
        xml
          .replace(/<[^>]*>/g, ' ')
          .replace(/\s+/g, ' ')
          .replaceAll('&amp;', '&')
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>'),
      )
    }
  }
  return pages
}

export async function extractOne(db: Database) {
  const lease = randomUUID()
  const [job] = await workerTx(db, (tx) =>
    tx.unsafe(
      `update platform.document_versions set lease=$1,
    lease_until=now()+interval '10 minutes',attempts=attempts+1 where id=(
      select id from platform.document_versions where extraction='pending' and (lease_until is null or lease_until<now())
      order by created_at for update skip locked limit 1) returning id,blob_id,workspace_id,attempts`,
      [lease],
    ),
  )
  if (!job) return false
  try {
    if (Number(job.attempts) > 2) throw Error('exhausted')
    const [file] = await workerTx(db, (tx) =>
      tx.unsafe('select size,mime from platform.blobs where id=$1', [job.blob_id]),
    )
    const bytes = Buffer.alloc(Number(file.size))
    for (let n = 0; n < bytes.length;) {
      const [part] = await workerTx(db, (tx) =>
        tx.unsafe('select bytes from platform.blob_parts where blob_id=$1 and start_at=$2', [job.blob_id, n]),
      )
      n += (part.bytes as Buffer).copy(bytes, n)
    }
    const pages = await extract(bytes, String(file.mime))
    await workerTx(db, async (tx) => {
      const updated = await tx.unsafe(
        'update platform.document_versions set extraction=$3,lease=null,lease_until=null where id=$1 and lease=$2 returning id',
        [job.id, lease, pages.length ? 'ready' : 'no_text'],
      )
      if (!updated.length) return
      for (let i = 0; i < pages.length; i += 10)
        await tx.unsafe(
          `insert into platform.document_text(workspace_id,version_id,page,content)
        select $1,$2,page,content from jsonb_to_recordset($3::jsonb) p(page int,content text)`,
          [job.workspace_id, job.id, JSON.stringify(pages.slice(i, i + 10))],
        )
    })
  } catch {
    await workerTx(db, (tx) =>
      tx.unsafe(
        `update platform.document_versions set extraction=case when attempts>=2 then 'failed' else 'pending' end,
      lease=null,lease_until=now()+interval '1 minute' where id=$1 and lease=$2`,
        [job.id, lease],
      ),
    )
  }
  return true
}
