// Access to one app against the recorded behaviour: people and roles, the team default,
// access requests, sharing outside the organization, and the "who can use this" change
// kinds of the Projects screen.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { asWorkspace, closeHost, host, person } from './host.js'
import { caller } from './router-host.js'
import { assertRecorded } from './fixtures.js'
import { accessScenario } from './access-scenario.js'
import { countFlights } from '../../app/server/src/db/database.js'
import { runInWorkspace } from '../../app/server/src/records/context.js'
import { setShareMailer } from '../../app/server/src/access/sharing.js'

after(closeHost)
const AREA = 'access'
type Body = Record<string, any>
const roleOf = async (db: Parameters<typeof accessScenario>[0], userId: string, w: string, appId: string) =>
  runInWorkspace(db, person(userId), w, {}, open => ({ args: {}, statements: ['select to_json(1) as r'], read: () => open.access.apps.get(appId)?.role ?? null }))

test('access: people and roles of an app, the team default', async () => {
  const { db } = await host()
  const s = await accessScenario(db)
  const { owner, member, colleague, outsider, w, apps, tables, op } = s
  const GRANTED = [/^people\[\d+\]\.granted(By|ById|At)$/]

  const people = await countFlights(() => op(owner, 'read_app_members', { appId: apps.tracker }))
  assertRecorded(AREA, 'app people (owner)', people.value, { ignore: GRANTED })
  assert.equal((await countFlights(() => op(owner, 'read_app_members', { appId: apps.tracker }))).flights, 1)
  assert.deepEqual((people.value.body as Body).people.map((p: Body) => [p.name, p.role, p.source]),
    [['Colleague Test', 'editor', 'team_default'], ['Member Test', 'editor', 'granted'], ['Owner Test', 'owner', 'organization_owner']])
  const asMember = await op(member, 'read_app_members', { appId: apps.tracker })
  assertRecorded(AREA, 'app people (member with an editor role)', asMember, { ignore: GRANTED })
  assert.deepEqual((asMember.body as Body).canGrant, ['viewer', 'editor'])
  assert.ok((asMember.body as Body).people.every((p: Body) => !('email' in p)), 'addresses are for owners of the app')
  assertRecorded(AREA, 'app people, app the member cannot open', await op(member, 'read_app_members', { appId: apps.calculator }))
  assertRecorded(AREA, 'app people, unknown app', await op(owner, 'read_app_members', { appId: w }))
  assert.equal((await op(owner, 'read_app_members', { appId: apps.retired })).status, 404)

  const set = (who: typeof owner, userId: string, role: string, appId = apps.tracker) => op(who, 'set_app_role', { appId, userId, role })
  const viewer = await countFlights(() => set(owner, colleague.userId, 'viewer'))
  assertRecorded(AREA, 'set role: colleague becomes viewer', viewer.value)
  assert.equal(viewer.flights, 1, 'a role change is one flight')
  assert.deepEqual([(viewer.value.body as Body).previous, (viewer.value.body as Body).role], ['editor', 'viewer'])
  assert.equal(await roleOf(db, colleague.userId, w, apps.tracker), 'viewer', 'the role holds on the next request')
  assertRecorded(AREA, 'set role: raise to owner', await set(owner, colleague.userId, 'owner'))
  assertRecorded(AREA, 'set role: lower to editor', await set(owner, colleague.userId, 'editor'))
  const removed = await set(owner, colleague.userId, 'none')
  assertRecorded(AREA, 'set role: remove', removed)
  assert.equal(await roleOf(db, colleague.userId, w, apps.tracker), null)
  assert.equal(((await op(owner, 'read_app_members', { appId: apps.tracker })).body as Body).people[0].role, 'none')
  // an editor cannot lift an exclusion, lower anyone, or grant more than their own role
  assertRecorded(AREA, 'set role (editor grants beyond their own role)', await set(member, colleague.userId, 'owner'))
  assertRecorded(AREA, 'set role, person outside the organization', await set(owner, outsider.userId, 'viewer'))
  assertRecorded(AREA, 'set role, unknown role', await set(owner, colleague.userId, 'admin'))
  const again = await set(owner, colleague.userId, 'editor')
  assertRecorded(AREA, 'set role: give a removed person a role again', again)
  assert.equal((again.body as Body).previous, 'none')
  const codes = async (run: Promise<{ status: number; body: unknown }>) => { const r = await run; return [r.status, (r.body as Body).error] }
  assert.deepEqual(await codes(set(member, colleague.userId, 'owner')), [403, 'role_above_own'])
  assert.deepEqual(await codes(set(member, colleague.userId, 'viewer')), [403, 'app_owner_required'])
  assert.deepEqual(await codes(set(member, member.userId, 'owner')), [400, 'own_role'])
  assert.deepEqual(await codes(set(member, owner.userId, 'viewer')), [400, 'organization_owner'])
  assert.deepEqual(await codes(set(colleague, member.userId, 'editor', apps.calculator)), [404, 'not_found'])
  assert.deepEqual(await codes(set(caller(owner, { principal: 'claude', channel: 'conversation-claude' }), colleague.userId, 'viewer')), [403, 'human_required'])

  // Decision A5: a role never opens a table; the answer names what the person cannot see.
  await op(owner, 'save_access_grid', { batch: { expectedVersion: ((await op(owner, 'read_access_grid')).body as Body).version, changes: [
    { subject: colleague.userId, kind: 'table', resourceId: tables.companies.id, read: false, write: false }, { subject: colleague.userId, kind: 'table', resourceId: tables.studies.id, read: true, write: false }] } })
  const warned = await set(owner, colleague.userId, 'owner')
  assert.deepEqual([(warned.body as Body).blockedTables, (warned.body as Body).readOnlyTables], [['Companies'], ['Studies']])

  await op(owner, 'read_app_members', { appId: apps.directory })      // the owner's snapshot is current again
  const def = await countFlights(() => op(owner, 'set_app_team_default', { appId: apps.directory, role: 'viewer' }))
  assertRecorded(AREA, 'team default: viewer', def.value)
  assert.equal(def.flights, 1)
  assert.equal(await roleOf(db, member.userId, w, apps.directory), 'viewer')
  assertRecorded(AREA, 'team default: none', await op(owner, 'set_app_team_default', { appId: apps.directory, role: 'none' }))
  assert.equal(await roleOf(db, member.userId, w, apps.directory), null)
  assertRecorded(AREA, 'team default (member, not allowed)', await op(member, 'set_app_team_default', { appId: apps.tracker, role: 'editor' }))
  assertRecorded(AREA, 'team default, owner is not a team role', await op(owner, 'set_app_team_default', { appId: apps.tracker, role: 'owner' }))

  const log = await s.audit('app.%')
  assert.deepEqual(log.map(r => r.action), ['app.role_changed', 'app.role_changed', 'app.role_changed', 'app.role_changed', 'app.role_changed', 'app.role_changed', 'app.team_default_changed', 'app.team_default_changed'])
  assert.ok(log.every(r => r.app_id === apps.tracker || r.app_id === apps.directory))
  assert.deepEqual(log[0].detail, { userId: colleague.userId, from: 'editor', to: 'viewer' })
})

test('access: asking for access to an app and answering', async () => {
  const { db } = await host()
  const s = await accessScenario(db)
  const { owner, member, colleague, outsider, w, apps, op } = s
  const ASK = 'POST /api/workspaces/:w/apps/:appId/access-requests'
  const ONE = 'GET /api/workspaces/:w/apps/:appId/access-requests/:requestId'
  const DECIDE = 'POST /api/workspaces/:w/apps/:appId/access-requests/:requestId'
  const named = (opName: string, name: string) => { void opName; return name }
  const ask = (who: typeof owner, input: Body, appId = apps.calculator) => op(who, 'request_app_access', { appId, ...input })
  const list = (who: typeof owner, appId = apps.calculator) => op(who, 'read_app_access_requests', { appId })
  const one = (who: typeof owner, requestId: string) => op(who, 'read_app_access_request', { appId: apps.calculator, requestId })
  const decide = (who: typeof owner, requestId: string, input: Body, appId = apps.calculator) => op(who, 'decide_app_access_request', { appId, requestId, ...input })

  const none = await countFlights(() => list(owner))
  assertRecorded(AREA, 'access requests, none yet (owner)', none.value)
  assert.equal((await countFlights(() => list(owner))).flights, 1)
  assertRecorded(AREA, named(ASK, 'ask for access, role not requestable'), await ask(member, { role: 'owner' }))
  await list(member)
  const asked = await countFlights(() => ask(member, { role: 'viewer', note: 'Synthetic request: please let me see the calculator' }))
  // No email is sent yet (the email module is a later phase): `emailed` is false.
  assertRecorded(AREA, named(ASK, 'ask for access'), asked.value)
  assert.equal(asked.flights, 1)
  const request = asked.value.body as Body
  assert.deepEqual([request.status, request.role, request.emailed], ['pending', 'viewer', false])
  const raised = await ask(member, { role: 'editor' })
  assertRecorded(AREA, named(ASK, 'ask for access again while one is pending'), raised)
  assert.deepEqual([(raised.body as Body).id, (raised.body as Body).role, (raised.body as Body).note], [request.id, 'editor', request.note])
  assert.equal(((await ask(member, { role: 'viewer' })).body as Body).role, 'editor', 'asking for less changes nothing')
  assertRecorded(AREA, named(ASK, 'ask for access (already an owner)'), await ask(owner, { role: 'viewer' }))
  assertRecorded(AREA, named(ASK, 'ask for access, person outside the organization'), await ask(outsider, { role: 'viewer' }))
  assert.equal((await ask(member, { role: 'viewer' }, w)).status, 404)
  assert.equal((await ask(member, { role: 'viewer' }, apps.retired)).status, 404)

  const mine = await list(member)
  assertRecorded(AREA, 'access requests, as the person who asked', mine)
  assert.deepEqual([(mine.body as Body).role, (mine.body as Body).mine.id, (mine.body as Body).requests], [null, request.id, []])
  const open = await list(owner)
  assertRecorded(AREA, 'access requests, one open (owner)', open)
  assert.deepEqual((open.body as Body).requests.map((r: Body) => [r.name, r.role, r.canApprove, r.canDecline]), [['Member Test', 'editor', true, true]])
  assertRecorded(AREA, named(ONE, 'one access request (owner)'), await one(owner, request.id))
  assertRecorded(AREA, named(ONE, 'one access request (the person who asked)'), await one(member, request.id))
  assertRecorded(AREA, named(ONE, 'one access request (someone who may not answer it)'), await one(colleague, request.id))
  assertRecorded(AREA, named(ONE, 'one access request, unknown'), await one(owner, w))
  assertRecorded(AREA, named(DECIDE, 'answer a request (the person who asked)'), await decide(member, request.id, { approve: true }))

  const approved = await countFlights(() => decide(owner, request.id, { approve: true }))
  assertRecorded(AREA, 'approve a request', approved.value)
  assert.equal(approved.flights, 1)
  assert.deepEqual([(approved.value.body as Body).status, (approved.value.body as Body).decidedBy, (approved.value.body as Body).alreadyHandled], ['approved', 'Owner Test', false])
  assert.equal(await roleOf(db, member.userId, w, apps.calculator), 'editor', 'the role holds on the next request')
  const handled = await decide(owner, request.id, { approve: false })
  assertRecorded(AREA, 'answer a request that was already answered', handled)
  assert.deepEqual([(handled.body as Body).status, (handled.body as Body).alreadyHandled], ['approved', true])

  // the directory is closed to the team; the member asks, the owner declines
  await op(owner, 'set_app_team_default', { appId: apps.directory, role: 'viewer' })
  const second = (await ask(member, { role: 'editor' }, apps.directory)).body as Body
  // a viewer of the app may not answer a request for Editor, and only an owner declines
  assert.equal((await decide(colleague, second.id, { approve: true }, apps.directory)).status, 404)
  await op(owner, 'set_app_role', { appId: apps.directory, userId: colleague.userId, role: 'editor' })
  const refusedDecline = await decide(colleague, second.id, { approve: false }, apps.directory)
  assert.deepEqual([refusedDecline.status, (refusedDecline.body as Body).error], [403, 'app_owner_required'])
  const declined = await decide(owner, second.id, { approve: false }, apps.directory)
  assertRecorded(AREA, 'decline a request', declined)
  assert.equal((declined.body as Body).status, 'declined')
  assert.equal(await roleOf(db, member.userId, w, apps.directory), 'viewer')
  assertRecorded(AREA, 'answer a request, invalid body', await decide(owner, second.id, {}, apps.directory))
  assertRecorded(AREA, 'access requests, after the answers', await list(owner))
  // an editor may approve a request for Editor
  const third = (await ask(member, { role: 'editor' }, apps.directory)).body as Body
  assert.equal(((await decide(colleague, third.id, { approve: true }, apps.directory)).body as Body).status, 'approved')
  // at most three new requests per app in 24 hours
  await op(owner, 'set_app_role', { appId: apps.directory, userId: member.userId, role: 'none' })
  const fourth = await ask(member, { role: 'viewer' }, apps.directory)
  assert.equal(fourth.status, 200)
  await decide(owner, (fourth.body as Body).id, { approve: false }, apps.directory)
  const fifth = await ask(member, { role: 'viewer' }, apps.directory)
  assert.deepEqual([fifth.status, (fifth.body as Body).error], [429, 'request_limit'])

  const actions = (await s.audit('app.access%')).map(r => r.action)
  assert.deepEqual(actions.filter(a => a === 'app.access_requested').length, 5)
  assert.deepEqual(actions.filter(a => a === 'app.access_request_decided').length, 4)
})

test('access: sharing an app outside the organization', async () => {
  const { db } = await host()
  const s = await accessScenario(db)
  const { owner, member, w, apps, op } = s
  const sent: Body[] = []
  const share = (more: Body) => ({ appId: apps.directory, appVersion: 1, mode: 'view', days: 30, reviewedSource: true, ...more })
  const confirm = (who: typeof owner, review: Body, digest = review.digest) => op(who, 'confirm_app_service_review', { reviewId: review.id, digest, confirmed: true })
  const version = async () => ((await op(owner, 'read_access_grid')).body as Body).version

  assertRecorded(AREA, 'app shares, none yet', await op(owner, 'list_app_shares', { appId: apps.directory }))
  const prepared = await countFlights(() => op(owner, 'prepare_app_sharing', share({ kind: 'public' })))
  assertRecorded(AREA, 'prepare a public link', prepared.value)
  assert.equal(prepared.flights, 1)
  const link = prepared.value.body as Body
  assert.equal(link.reviewUrl, `https://platform.test/?tab=apps&workspaceId=${w}&serviceReview=${link.id}`)
  assert.deepEqual(link.body.bindings.map((b: Body) => [b.fields, b.writable]), [[['name', 'stage', 'funding'], []]])
  const review = await countFlights(() => op(owner, 'read_app_service_review', { reviewId: link.id }))
  assertRecorded(AREA, 'read the sharing review', review.value)
  assert.equal(review.flights, 1)
  assertRecorded(AREA, 'read the sharing review (member)', await op(member, 'read_app_service_review', { reviewId: link.id }))
  assertRecorded(AREA, 'confirm the sharing review, wrong digest', await confirm(owner, link, '0'.repeat(64)))
  // a model-visible call never confirms; the panel needs an approval token
  assert.equal((await confirm(caller(owner, { principal: 'claude', channel: 'conversation-claude' }), link)).status, 403)
  assert.equal(((await confirm(caller(owner, { channel: 'panel-claude' }), link)).body as Body).error, 'approval_required')

  const before = await version()
  const confirmed = await countFlights(() => confirm(owner, link))
  assertRecorded(AREA, 'confirm the public link', confirmed.value)
  assert.equal(confirmed.flights, 1)
  const made = confirmed.value.body as Body
  assert.match(made.url, /^https:\/\/platform\.test\/shared-app#[A-Za-z0-9_-]{43}$/)
  assert.ok(await version() > before, 'a share raises the access version')
  // The link is shown once: only the hash of its token is stored, so a second confirmation
  // and the stored review answer without it.
  const twice = await confirm(owner, link)
  assertRecorded(AREA, 'confirm the public link a second time', twice)
  assert.deepEqual(twice.body, { id: made.id, kind: 'public', url: null })
  const stored = await op(owner, 'read_app_service_review', { reviewId: link.id })
  assertRecorded(AREA, 'read the sharing review after confirmation', stored)
  const token = made.url.split('#')[1]
  const kept = await asWorkspace(db, w, async tx => [await tx.unsafe('select row_to_json(p) as p from platform.previews p where id = $1', [link.id]), await tx.unsafe('select row_to_json(s) as s from platform.app_shares s where id = $1', [made.id])])
  assert.deepEqual(kept.map(rows => rows.length), [1, 1])
  assert.ok(!JSON.stringify(kept).includes(token), 'the token is stored nowhere')

  // By email: refused while no email module is registered, never reported as sent.
  const noMail = await op(owner, 'prepare_app_sharing', share({ kind: 'email', email: 'external.reviewer@example.invalid', mode: 'edit', days: 7 }))
  assert.deepEqual([noMail.status, (noMail.body as Body).error], [503, 'capability_unavailable'])
  setShareMailer(async message => { sent.push(message) })
  try {
    const invite = await op(owner, 'prepare_app_sharing', share({ kind: 'email', email: 'External.Reviewer@example.invalid', mode: 'edit', days: 7 }))
    assertRecorded(AREA, 'prepare an e-mail invitation with edit rights', invite)
    assert.deepEqual([(invite.body as Body).body.email, (invite.body as Body).body.bindings[0].writable], ['external.reviewer@example.invalid', ['name', 'stage', 'funding']])
    assertRecorded(AREA, 'confirm the e-mail invitation', await confirm(owner, invite.body as Body))
    assert.equal(sent.length, 1)
    assert.deepEqual([sent[0].to, sent[0].appName, sent[0].days], ['external.reviewer@example.invalid', 'Company directory', 7])
    assert.match(sent[0].link, /^https:\/\/platform\.test\/join-app#[A-Za-z0-9_-]{43}$/)
    // the same address cannot be invited twice while the first invitation stands
    const dup = (await op(owner, 'prepare_app_sharing', share({ kind: 'email', email: 'external.reviewer@example.invalid' }))).body as Body
    assert.equal(((await confirm(owner, dup)).body as Body).error, 'already_shared')
    assertRecorded(AREA, 'prepare sharing, e-mail missing', await op(owner, 'prepare_app_sharing', share({ kind: 'email' })))
  } finally { setShareMailer(undefined) }

  // The recording refused the tracker for its old source format (409 source_review); every
  // app reaches data through bindings now, so it can be shared.
  assert.equal((await op(owner, 'prepare_app_sharing', share({ kind: 'public', appId: apps.tracker }))).status, 200)
  assertRecorded(AREA, 'prepare sharing, stale app version', await op(owner, 'prepare_app_sharing', share({ kind: 'public', appVersion: 8 })))
  assertRecorded(AREA, 'prepare sharing (member, not allowed)', await op(member, 'prepare_app_sharing', share({ kind: 'public' })))
  assertRecorded(AREA, 'prepare sharing, unknown app', await op(owner, 'prepare_app_sharing', share({ kind: 'public', appId: w })))
  assert.equal((await op(owner, 'prepare_app_sharing', share({ kind: 'public', mode: 'edit' }))).status, 400)
  // a review confirmed after the app changed is refused
  const stale = (await op(owner, 'prepare_app_sharing', share({ kind: 'public' }))).body as Body
  await asWorkspace(db, w, tx => tx.unsafe('update platform.apps set version = version + 1 where id = $1', [apps.directory]))
  assert.equal(((await confirm(owner, stale)).body as Body).error, 'app_changed')

  const shares = await countFlights(() => op(owner, 'list_app_shares', { appId: apps.directory }))
  assertRecorded(AREA, 'app shares (owner)', shares.value)
  assert.equal(shares.flights, 1)
  const rows = shares.value.body as Body[]
  assert.deepEqual(rows.map(r => [r.kind, r.email, r.mode]), [['email', 'external.reviewer@example.invalid', 'edit'], ['public', null, 'view']])
  assertRecorded(AREA, 'app shares (member)', await op(member, 'list_app_shares', { appId: apps.directory }))
  assertRecorded(AREA, 'read a review, unknown', await op(owner, 'read_app_service_review', { reviewId: w }))
  assertRecorded(AREA, 'revoke a share (member, not allowed)', await op(member, 'revoke_app_share', { shareId: rows[0].id }))
  const beforeRevoke = await version()
  const revoked = await countFlights(() => op(owner, 'revoke_app_share', { shareId: rows[0].id }))
  assertRecorded(AREA, 'revoke a share', revoked.value)
  assert.equal(revoked.flights, 1)
  assert.ok(await version() > beforeRevoke, 'revoking raises the access version')
  assertRecorded(AREA, 'revoke a share a second time', await op(owner, 'revoke_app_share', { shareId: rows[0].id }))
  assertRecorded(AREA, 'revoke a share, unknown', await op(owner, 'revoke_app_share', { shareId: w }))
  const after = await op(owner, 'list_app_shares', { appId: apps.directory })
  assertRecorded(AREA, 'app shares, after revoking', after)
  assert.ok((after.body as Body[])[0].revoked_at)

  const log = await s.audit('app.share%')
  assert.deepEqual(log.map(r => r.action), ['app.shared', 'app.shared', 'app.share_revoked'])
  assert.equal((log[0].how as Body).kind, 'approval')
})

test('access: who can use a project or an app (set_project_access, set_component_access)', async () => {
  const { db } = await host()
  const s = await accessScenario(db)
  const { owner, member, colleague, w, apps, projects, op } = s
  const P = 'previews-workspace'
  type Preview = { id: string; digest: string }
  const prepare = (who: typeof owner, operation: Body) => op(who, 'prepare_workspace_change', { operation })
  const confirm = (who: typeof owner, preview: Preview) => op(who, 'confirm_workspace_change', { previewId: preview.id, digest: preview.digest, confirmed: true })
  const roles = async (appId: string) => Promise.all([member, colleague].map(p => roleOf(db, p.userId, w, appId)))

  // a project: only the colleague, then everyone again
  const some = await prepare(owner, { kind: 'set_project_access', nodeId: projects.oncology, expectedVersion: 1, allowedUsers: [colleague.userId], ai: false })
  assertRecorded(P, 'project access: only some people, no assistants: prepare', some)
  const applied = await countFlights(() => confirm(owner, some.body as Preview))
  assertRecorded(P, 'project access: only some people, no assistants: confirm', applied.value)
  assert.deepEqual(applied.value.body, { workspaceId: w, workspaceFoundation: true, status: 'saved', id: projects.oncology, version: 2 })
  // each app of the project: closed to the team, open to the colleague; the calculator is in another project
  assert.deepEqual([await roles(apps.tracker), await roles(apps.directory), await roles(apps.calculator)], [[null, 'editor'], [null, 'editor'], [null, null]])
  assert.equal((await prepare(owner, { kind: 'set_project_access', nodeId: projects.oncology, expectedVersion: 1, allowedUsers: null, ai: true })).status, 409)
  const all = await prepare(owner, { kind: 'set_project_access', nodeId: projects.oncology, expectedVersion: 2, allowedUsers: null, ai: true })
  assertRecorded(P, 'project access: everyone again: prepare', all)
  assertRecorded(P, 'project access: everyone again: confirm', await confirm(owner, all.body as Preview))
  assert.deepEqual([await roles(apps.tracker), await roles(apps.directory)], [['editor', 'editor'], ['editor', 'editor']])
  assertRecorded(P, 'project access (member, not allowed)', await prepare(member, { kind: 'set_project_access', nodeId: projects.operations, expectedVersion: 1, allowedUsers: null, ai: true }))
  assert.equal((await prepare(owner, { kind: 'set_project_access', nodeId: w, expectedVersion: 1, allowedUsers: null, ai: true })).status, 404)
  assert.equal((await prepare(owner, { kind: 'set_project_access', nodeId: projects.operations, expectedVersion: 1, allowedUsers: [w], ai: true })).status, 404)

  // an app: only the member, then everyone again
  const one = await prepare(owner, { kind: 'set_component_access', componentId: apps.calculator, expectedVersion: 1, allowedUsers: [member.userId], ai: false })
  assertRecorded(P, 'app access: only some people, no assistants: prepare', one)
  const saved = await confirm(owner, one.body as Preview)
  assertRecorded(P, 'app access: only some people, no assistants: confirm', saved)
  assert.equal((saved.body as Body).version, 2)
  assert.deepEqual(await roles(apps.calculator), ['editor', null])
  const open = await prepare(owner, { kind: 'set_component_access', componentId: apps.calculator, expectedVersion: 2, allowedUsers: null, ai: true })
  assertRecorded(P, 'app access: everyone again: prepare', open)
  assertRecorded(P, 'app access: everyone again: confirm', await confirm(owner, open.body as Preview))
  assert.deepEqual(await roles(apps.calculator), ['editor', 'editor'])
  assertRecorded(P, 'app access (member, not allowed)', await prepare(member, { kind: 'set_component_access', componentId: apps.tracker, expectedVersion: 1, allowedUsers: null, ai: true }))
  // access is changed on the website: the panel cannot confirm it
  const again = await prepare(owner, { kind: 'set_component_access', componentId: apps.calculator, expectedVersion: 3, allowedUsers: [], ai: true })
  assert.equal(((await confirm(caller(owner, { channel: 'panel-claude' }), again.body as Preview)).body as Body).error, 'website_required')

  const log = await s.audit('access.audience')
  assert.equal(log.length, 4)
  assert.ok(log.every(r => (r.how as Body).kind === 'approval'))
})
