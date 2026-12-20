import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  bridge,
  access,
  typeAccess,
  visibleFields,
  derived,
  fail,
  id,
  member,
  checksum,
  incoming,
  writeRecord,
  acceptBlob,
  validateData,
  type Connection,
  type Actor,
} from './core.js'
import { questionsSchema, questionProblem, activeQuestions } from './questions.js'
import { definePreviews } from '../previews/core.js'
import { define } from '../router/route.js'
import { invalid, notFound, forbidden, stateOf } from '../db/errors.js'
import { viewQuery, viewFields } from '../database/views.js'
import { queryRecords } from '../records/query.js'
import { save } from '../records/save.js'
import type { Platform } from '../router/types.js'
import type { Json } from '../services/scope.js'
import { requireScreened } from './file-screening.js'
export const exchangeSchema = z
  .object({
    projectId: id.optional(),
    kind: z.enum(['form', 'view']),
    name: z.string().trim().min(1).max(100),
    typeId: id,
    fields: z.array(z.string()).min(1).max(100),
    questions: questionsSchema.optional(),
    fileRequest: z
      .object({
        label: z.string().trim().min(1).max(200),
        required: z.boolean(),
        maxFiles: z.number().int().min(1).max(3),
      })
      .optional(),
    viewId: id.optional(),
    days: z.number().int().min(1).max(90),
    /** X2, D33 (6.9): 'direct' lets valid responses create records without review; files still go to review. */ intake:
      z.enum(['review', 'direct']).default('review'),
  })
  .strict()
export async function exchangeReview(tx: Connection, a: Actor, w: string, input: z.infer<typeof exchangeSchema>) {
  if (input.projectId) {
    if (input.kind !== 'form') fail(400, 'project_form', 'Project context is supported for response forms')
    if (
      !(await tx.query('select id from platform.projects where id=$1 and archived_at is null', [input.projectId])).rows
        .length
    )
      return notFound()
  }
  const p = await access(tx, a, w, true)
  if (p.role !== 'owner') fail(403, 'owner_required', 'Owner required')
  const { type, policy } = await typeAccess(tx, a, w, input.typeId),
    fields = visibleFields(type.fields, policy, a)
  if (
    new Set(input.fields).size !== input.fields.length ||
    input.fields.some(
      (k) =>
        !fields.some(
          (f) =>
            f.key === k &&
            !['document', 'relationship', 'person'].includes(f.kind) &&
            !(input.kind === 'form' && derived(f)),
        ),
    )
  )
    fail(400, 'invalid_field', 'Choose distinct permitted simple fields')
  if (input.kind === 'form' && fields.some((f) => f.required && !input.fields.includes(f.key)))
    fail(400, 'required_field', 'Include every required field')
  const view = input.viewId
    ? (
        await tx.query('SELECT * FROM platform.views WHERE id=$1 AND workspace_id=$2 AND table_id=$3', [
          input.viewId,
          w,
          input.typeId,
        ])
      ).rows[0]
    : null
  if (input.kind === 'view' && !view) fail(400, 'view_required', 'Choose a saved view')
  if (view && viewFields(view.config).some((k) => !fields.some((f) => f.key === k)))
    fail(403, 'view_scope', 'View uses unavailable fields')
  const selected = fields.filter((f) => input.fields.includes(f.key)),
    questions =
      input.kind === 'form'
        ? (input.questions ?? selected.map((f) => ({ field: f.key, required: f.required, help: '' })))
        : []
  const problem = input.kind === 'form' ? questionProblem(questions, selected) : null
  if (problem) fail(400, 'invalid_questions', problem)
  if (input.kind === 'view' && input.fileRequest) fail(400, 'read_only', 'File requests require a response form')
  if (input.kind === 'view' && input.intake === 'direct') fail(400, 'read_only', 'A published view collects nothing')
  return {
    input,
    typeVersion: type.version,
    fields: selected,
    view: view ? { id: view.id, version: view.version, config: view.config } : null,
    questions,
    publicAccess: 'Anyone holding the generated link until expiry or revocation',
    mode: input.kind === 'view' ? 'publish' : 'collect',
    intake: input.intake,
    effect:
      input.kind === 'view'
        ? 'Publish: share these selected fields from this LIVE view, including future matching values. No edit permission.'
        : input.intake === 'direct'
          ? 'Collect: each valid response creates a new record directly. Attached files wait for a reviewer, and a response that may repeat an existing record also waits for review.'
          : 'Collect submissions and requested originals only. Responses enter the shared database only after separate reviewed acceptance.',
  }
}

const config = (i: unknown) => {
  const v = exchangeSchema.safeParse(i)
  return v.success ? v.data : invalid(v.error.issues[0].message)
}
const owner = (tx: Connection) => {
  if (tx.scope?.access.orgRole !== 'owner' || tx.app) forbidden()
}
async function response(tx: Connection, i: Json) {
  const [row] = (
    await tx.query(
      `select s.*,l.configuration from platform.collection_submissions s join platform.external_links l on l.id=s.link_id
  where s.id=$1 and not exists(select 1 from platform.external_rejections r where r.object_id=s.id) for update of s`,
      [i.submissionId],
    )
  ).rows
  if (!row) return notFound()
  return row
}
definePreviews('workspace', {
  create_collection_link: {
    prepare: (c, i) =>
      member(c, true, async (tx, a, w) => {
        const input = config(i.config),
          review = await exchangeReview(tx, a, w, input)
        return {
          operation: { kind: i.kind, config: input, viewVersion: review.view?.version ?? null },
          shown: { collectionReview: review, effect: review.effect },
        }
      }),
    apply: (c, i) =>
      member(c, true, async (tx, a, w) => {
        const input = config(i.config),
          review = await exchangeReview(tx, a, w, input)
        if (i.viewVersion !== (review.view?.version ?? null)) fail(409, 'preview_changed', 'The view changed')
        const raw = randomBytes(32).toString('base64url'),
          linkId = randomUUID()
        await tx.query(
          `insert into platform.external_links(id,workspace_id,owner_id,kind,token_hash,configuration,expires_at)
     values ($1,$2,$3,$4,$5,$6,now()+make_interval(days=>$7))`,
          [linkId, w, a.userId, input.kind, checksum(raw), JSON.stringify(review), input.days],
        )
        await tx.query("select platform.log('external_link.created',jsonb_build_object('id',$1::uuid))", [linkId])
        return { id: linkId, path: '/collect#' + raw, url: c.platform.origin + '/collect#' + raw }
      }),
  },
  revoke_collection_link: {
    prepare: (c, i) =>
      member(c, true, async (tx) => {
        owner(tx)
        const [r] = (
          await tx.query('select configuration from platform.external_links where id=$1 and revoked_at is null', [
            i.linkId,
          ])
        ).rows
        if (!r) return notFound()
        return { operation: i, shown: { effect: 'Revoke access to ' + r.configuration.input.name } }
      }),
    apply: (c, i) =>
      member(c, true, async (tx) => {
        owner(tx)
        if (
          !(
            await tx.query(
              'update platform.external_links set revoked_at=now() where id=$1 and revoked_at is null returning id',
              [i.linkId],
            )
          ).rows.length
        )
          return notFound()
        await tx.query(
          "select platform.log('external_link.revoked',jsonb_build_object('id',$1::uuid,'reason',$2::text))",
          [i.linkId, i.reason],
        )
        return { revoked: true }
      }),
  },
  accept_collection_response: {
    prepare: (c, i) =>
      member(c, true, async (tx, a, w) => {
        const r = await response(tx, i),
          typeId = r.configuration.input.typeId
        if (r.record_id) return invalid('Already accepted')
        const { type } = await typeAccess(tx, a, w, typeId, true)
        if (!i.data || typeof i.data !== 'object') return invalid('Missing data')
        validateData(type.fields, i.data as Json)
        return {
          operation: i,
          shown: {
            responseReview: { original: r.data, proposed: i.data, typeId },
            effect: 'Create one record from this response.',
          },
        }
      }),
    apply: (c, i) =>
      member(c, true, async (tx, a, w) => {
        const r = await response(tx, i),
          typeId = r.configuration.input.typeId
        if (r.record_id) return invalid('Already accepted')
        await typeAccess(tx, a, w, typeId, true)
        const recordId = (await writeRecord(tx, typeId, i.data as Json)).objects[0].id
        await tx.query('update platform.collection_submissions set record_id=$2 where id=$1', [r.id, recordId])
        return { recordId }
      }),
  },
  accept_submission_file: {
    prepare: (c, i) =>
      member(c, true, async (tx, a, w) => {
        const r = await response(tx, i)
        await typeAccess(tx, a, w, r.configuration.input.typeId, true)
        const file = r.files.find((f: Json) => f.id === i.fileId && !f.versionId)
        if (!file) return notFound()
        return { operation: i, shown: { filename: file.filename, effect: 'Keep this file as an original document.' } }
      }),
    apply: (c, i) =>
      member(c, true, async (tx, a, w) => {
        const r = await response(tx, i)
        await typeAccess(tx, a, w, r.configuration.input.typeId, true)
        const file = r.files.find((f: Json) => f.id === i.fileId && !f.versionId)
        if (!file) return notFound()
        file.versionId = await acceptBlob(tx, file, i.ai === true)
        await tx.query('update platform.collection_submissions set files=$2 where id=$1', [
          r.id,
          JSON.stringify(r.files),
        ])
        return { versionId: file.versionId }
      }),
  },
})
define({
  list_collection_responses: {
    scope: 'workspace',
    run: (c, i) =>
      member(c, false, async (tx, a, w) => {
        const offset = Math.max(0, Number(i.offset) || 0)
        const ids = '{' + [...tx.scope!.access.tables.keys()].join(',') + '}'
        const links = (
          await tx.query(
            `select id,kind,configuration->'input'->>'name' name,expires_at,revoked_at from platform.external_links
   where (configuration->'input'->>'typeId')::uuid=any($1::uuid[]) order by created_at desc limit 100`,
            [ids],
          )
        ).rows
        const rows = (
          await tx.query(
            `select s.*,l.configuration->'input'->>'name' as "typeName" from platform.collection_submissions s
   join platform.external_links l on l.id=s.link_id where (l.configuration->'input'->>'typeId')::uuid=any($1::uuid[])
   order by s.created_at desc limit 26 offset $2`,
            [ids, offset],
          )
        ).rows
        return { links, responses: rows.slice(0, 25), nextOffset: rows.length > 25 ? offset + 25 : null }
      }),
  },
})

export async function collection(p: Platform, hash: string, method: string, url: URL, body: Json) {
  const [index] = await p.db.transaction(async (tx) => {
    await tx.unsafe("select set_config('platform.external_token',$1,true)", [hash])
    return tx.unsafe('select * from platform.exchange_tokens where token_hash=$1', [hash])
  })
  if (!index?.link_id) return notFound()
  const link = String(index.link_id),
    w = String(index.workspace_id),
    user = 'recipient:' + link,
    principal = 'recipient' as const
  const session = { userId: user, linkId: link, principal, requestId: randomUUID() }
  const args = { workspace: w, principal, user, link, request: session.requestId, write: method === 'POST' }
  return p.db.approval(w, async (db) => {
    const {
      results: [config],
    } = await db.request(args, [
      `select l.configuration as r from platform.external_links l
    join platform.tables t on t.id=(l.configuration->'input'->>'typeId')::uuid
    where l.revoked_at is null and l.expires_at>now() and t.archived_at is null and t.version=(l.configuration->>'typeVersion')::int
    and not (platform.request_workspace()->>'archived')::boolean and (l.kind='form' or exists(select 1 from platform.views v
      where v.id=(l.configuration->'view'->>'id')::uuid and v.version=(l.configuration->'view'->>'version')::int)) for share of l`,
    ])
    if (!config) return notFound('This link is unavailable')
    const { input, fields, questions, view } = config as Json
    const info = {
      kind: input.kind,
      name: input.name,
      fields: fields.map(({ key, name, kind, required, options, multiple }: Json) => ({
        key,
        name,
        kind,
        required,
        options,
        multiple,
      })),
      questions,
      fileRequest: input.fileRequest,
    }
    if (method === 'GET') {
      if (input.kind === 'form') return info
      const page = Math.max(0, Number(url.searchParams.get('page')) || 0)
      const data = await queryRecords(db, session, w, {
        table: input.typeId,
        select: input.fields,
        ...viewQuery(view.config),
        count: true,
        limit: 50,
        offset: page * 50,
      })
      return { ...info, rows: data.rows.map(({ data }) => ({ data })), page, total: data.total }
    }
    if (method !== 'POST' || input.kind !== 'form') return forbidden()
    const submission = z
      .object({
        nonce: id,
        confirmed: z.literal(true),
        data: z.record(z.string(), z.unknown()),
        files: z
          .array(
            z.object({
              filename: z.string().min(1).max(250),
              mime: z.string().max(150),
              base64: z.string().max(7000000),
            }),
          )
          .max(input.fileRequest?.maxFiles ?? 0)
          .default([]),
      })
      .safeParse(body)
    if (!submission.success) return invalid('Invalid submission')
    const { nonce, data, files } = submission.data
    if (input.fileRequest?.required && !files.length) return invalid('A file is required')
    const active = activeQuestions(questions, data),
      selected = fields.filter((f: Json) => active.has(f.key))
    validateData(
      selected.map((f: Json) => ({
        ...f,
        required: f.required || questions.some((q: Json) => q.field === f.key && q.required),
      })),
      data,
    )
    const sid = randomUUID()
    const result = await db.transaction(async (raw) => {
      await raw.unsafe("select set_config('platform.args',$1,true)", [JSON.stringify(args)])
      await raw.unsafe('select platform.begin_request()')
      const [r] = await raw.unsafe(
        `insert into platform.collection_submissions(id,workspace_id,link_id,nonce,data)
    values ($1,$2,$3,$4,$5) on conflict(link_id,nonce) do nothing returning id`,
        [sid, w, link, nonce, JSON.stringify(data)],
      )
      if (!r)
        return (
          await raw.unsafe('select id from platform.collection_submissions where nonce=$1 and link_id=$2', [
            nonce,
            link,
          ])
        )[0]
      const list = []
      for (const f of files) {
        const bytes = Buffer.from(f.base64, 'base64')
        requireScreened({ ...f, bytes })
        list.push({
          id: randomUUID(),
          filename: f.filename,
          mime: f.mime,
          checksum: checksum(bytes),
          blob_id: await incoming(bridge(raw, w, user), f, bytes),
        })
      }
      await raw.unsafe('update platform.collection_submissions set files=$2 where id=$1', [sid, JSON.stringify(list)])
      await raw.unsafe('set local role none')
      if (input.intake === 'direct') {
        try {
          const saved = await save(db, session, w, [{ kind: 'create_record', table: input.typeId, values: data }])
          await raw.unsafe('update platform.collection_submissions set record_id=$2 where id=$1', [
            sid,
            saved.rows[0].id,
          ])
        } catch (e) {
          if (!['PV009', '23505'].includes(stateOf(e) ?? '') && (e as any).code !== 'duplicate') throw e
        }
      }
      return { id: sid }
    })
    await db.transaction((tx) => tx.unsafe('set local role none'))
    await db.finishApproval(args, 'select 1')
    return result
  })
}
