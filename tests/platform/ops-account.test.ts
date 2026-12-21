// The account operations through the router: sign-in state, first use, team, invitations
// with grants, and the Subscription page's read.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { closeHost, host, newAccount, newTable, person } from './host.js'
import { caller, platformFor, call } from './router-host.js'
import { loadSnapshot } from '../../app/server/src/access/snapshot.js'
import { countFlights } from '../../app/server/src/db/database.js'

after(closeHost)

test('first use: nothing exists until initialize_account, then one organization, workspace and project', async () => {
  const { db } = await host()
  const platform = platformFor(db)
  const account = await newAccount(db, 'first')
  const me = caller(account)
  assert.deepEqual((await call(platform, null, 'me')).body, { error: 'unauthenticated', message: 'Sign in to TrialAgents' })
  assert.deepEqual((await call(platform, null, 'read_config')).body, { frameUrl: platform.frameUrl, simpleApps: true, brand: 'TrialAgents', demo: false })
  const before = await countFlights(() => call(platform, me, 'me'))
  assert.equal(before.flights, 1)
  assert.deepEqual(before.value.body, { user: { id: account.userId, email: account.email, first_name: 'First', last_name: 'Test', name: 'First Test' }, csrf: 'token', workspaces: [] })
  // a write without the session's token is refused
  assert.deepEqual(await call(platform, me, 'initialize_account', {}, { csrf: 'other' }), { status: 403, body: { error: 'csrf', message: 'Refresh and retry' } })
  const [first, second] = await Promise.all([call(platform, me, 'initialize_account'), call(platform, me, 'initialize_account')])
  const [workspace] = (first.body as { workspaces: { id: string; name: string; role: string; organization: string; ai_enabled: boolean }[] }).workspaces
  assert.deepEqual((second.body as { workspaces: unknown[] }).workspaces, (first.body as { workspaces: unknown[] }).workspaces)
  assert.deepEqual([workspace.name, workspace.role, workspace.organization, workspace.ai_enabled], ['My account', 'owner', "First's organization", true])
  const [{ orgs }] = await db.run('select count(*)::int as orgs from platform.org_members where user_id = $1', [account.userId])
  assert.equal(orgs, 1)
  const projects = await db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.workspaces', $1, true)", [`{${workspace.id}}`])
    return tx.unsafe('select name from platform.projects where workspace_id = $1', [workspace.id])
  })
  assert.deepEqual(projects.map(row => row.name), ['Project 1'])
  // a second workspace, by its owner only and on the website only
  const added = await call(platform, me, 'create_workspace', { name: 'Trials' })
  assert.equal(added.status, 200)
  assert.equal((await call(platform, { ...me, channel: 'panel-claude', principal: 'claude' }, 'create_workspace', { name: 'x' })).status, 403)
  assert.equal(((await call(platform, me, 'me')).body as { workspaces: unknown[] }).workspaces.length, 2)
})

test('team: invitation with grants, members list, owner role, removal', async () => {
  const { db } = await host()
  const platform = platformFor(db)
  const owner = caller(await newAccount(db, 'owner'))
  const [workspace] = ((await call(platform, owner, 'initialize_account')).body as { workspaces: { id: string }[] }).workspaces
  const w = workspace.id
  const table = await newTable(db, { workspaceId: w, owner: owner.userId }, { key: 'studies', label: 'Studies', columns: [{ key: 'title', label: 'Title', kind: 'text' }] })
  const hidden = await newTable(db, { workspaceId: w, owner: owner.userId }, { key: 'budget', label: 'Budget', columns: [{ key: 'title', label: 'Title', kind: 'text' }] })

  const invited = await call(platform, owner, 'create_invitation', { label: 'Colleague', role: 'viewer', allowedTypes: null, days: 7, confirmed: true,
    accessRules: [{ kind: 'table', resourceId: hidden.id, read: 'deny', write: 'deny' }] }, { workspace: w })
  assert.equal(invited.status, 200)
  const { id, path } = invited.body as { id: string; path: string }
  assert.match(path, /^\/join#[A-Za-z0-9_-]{43}$/)
  const token = path.slice(6)
  assert.equal((await call(platform, owner, 'create_invitation', { label: 'x', role: 'viewer', days: 7 }, { workspace: w })).status, 400)
  const list = (await call(platform, owner, 'list_invitations', {}, { workspace: w })).body as Record<string, unknown>[]
  assert.deepEqual(Object.keys(list[0]).sort(), ['accepted_at', 'accepted_by', 'allowed_types', 'expires_at', 'id', 'label', 'revoked_at', 'role'])
  assert.deepEqual([list[0].id, list[0].role], [id, 'viewer'])

  const colleague = caller(await newAccount(db, 'colleague'))
  assert.deepEqual((await call(platform, colleague, 'read_invitation', { token })).body, { workspace: "Owner's organization", role: 'viewer', tables: [], accepted: false })
  assert.deepEqual((await call(platform, colleague, 'accept_invitation', { token, confirmed: true })).body, { workspaceId: w, accepted: true })
  assert.deepEqual((await call(platform, colleague, 'accept_invitation', { token, confirmed: true })).body, { workspaceId: w, accepted: true }, 'accepting twice is the same answer')
  const stranger = caller(await newAccount(db, 'stranger'))
  assert.equal((await call(platform, stranger, 'read_invitation', { token })).status, 404)
  // the grants: view on every table, none on the denied one
  const access = await loadSnapshot(db, w, person(colleague.userId), true)
  assert.equal(access?.tables.get(table.id), 'view')
  assert.equal(access?.tables.has(hidden.id), false)

  const members = (await call(platform, owner, 'list_members', {}, { workspace: w })).body as Record<string, unknown>[]
  assert.deepEqual(members.map(m => [m.user_id, m.organization_owner, m.kind, m.role]), [[owner.userId, true, 'member', 'owner'], [colleague.userId, false, 'member', 'member']])
  assert.equal((await call(platform, colleague, 'list_members', {}, { workspace: w })).status, 403)
  assert.equal((await call(platform, stranger, 'list_members', {}, { workspace: w })).status, 404)

  // the last owner cannot step down; with a second owner they can
  const role = (userId: string, to: string, as = owner) => call(platform, as, 'set_organization_role', { userId, role: to }, { workspace: w })
  assert.deepEqual((await role(owner.userId, 'member')).body, { error: 'last_owner', message: 'An organization needs at least one owner. Make someone else an owner first.' })
  assert.deepEqual((await role(colleague.userId, 'owner')).body, { userId: colleague.userId, role: 'owner', changed: true })
  assert.equal((await role(colleague.userId, 'owner')).body && ((await role(colleague.userId, 'owner')).body as { changed: boolean }).changed, false)
  assert.equal((await call(platform, owner, 'read_member_removal', { userId: colleague.userId }, { workspace: w })).status, 409, 'an owner is made a member first')
  assert.equal((await role(colleague.userId, 'member')).status, 200)

  const preview = await call(platform, owner, 'read_member_removal', { userId: colleague.userId }, { workspace: w })
  assert.deepEqual(preview.body, { userId: colleague.userId, name: 'Colleague Test', workspaces: 1, apps: 0, automations: 0 })
  assert.equal((await call(platform, owner, 'remove_member', { userId: owner.userId }, { workspace: w })).status, 400)
  assert.equal((await call(platform, owner, 'remove_member', { userId: colleague.userId }, { workspace: w })).status, 200)
  assert.equal(await loadSnapshot(db, w, person(colleague.userId), true), null, 'a removed member reaches nothing')
  assert.equal(((await call(platform, colleague, 'me')).body as { workspaces: unknown[] }).workspaces.length, 0)
})

test('subscription: owners on the website read the plan, its use and the plans on offer', async () => {
  const { db } = await host()
  const platform = platformFor(db, {})
  const owner = caller(await newAccount(db, 'owner'))
  await call(platform, owner, 'initialize_account')
  const read = await call(platform, owner, 'read_subscription')
  const body = read.body as Record<string, any>
  assert.equal(read.status, 200)
  assert.deepEqual([body.plan, body.planName, body.status, body.checkoutAvailable, body.upcomingPayment], ['free', 'Free', null, true, null])
  assert.deepEqual(body.usage, { externalEmails: 0, apps: 0, members: 1, storage: 0 })
  assert.deepEqual(body.limits, { externalEmails: 10, apps: 5, members: 3, storage: 2 ** 30 })
  assert.deepEqual(body.plans.map((p: any) => [p.id, p.price?.amount ?? null, p.action]), [['free', 0, null], ['startup', 19500, 'checkout'], ['business', 49500, 'checkout'], ['enterprise', null, 'contact']])
  assert.equal((await call(platform, { ...owner, channel: 'panel-chatgpt', principal: 'chatgpt' }, 'read_subscription')).status, 403)
  const checkout = await call(platform, owner, 'start_subscription_checkout', { plan: 'startup' })
  assert.deepEqual(checkout.body, { url: 'https://stripe.test/checkout' })
})

test('checkout returns to the selected workspace and rejects a conflicting organization', async () => {
  const { db } = await host()
  const platform = platformFor(db, {})
  const owner = caller(await newAccount(db, 'billing'))
  const first = await call(platform, owner, 'initialize_account')
  const [workspace] = (first.body as { workspaces: { id: string; organizationId: string }[] }).workspaces
  const input = { workspaceId: workspace.id, organizationId: workspace.organizationId, plan: 'startup' }
  let requests = 0
  platform.billing!.stripe.request = async (path, form) => {
    if (path.startsWith('/products')) return { id: path.split('/')[2] }
    requests++
    for (const key of ['success_url', 'cancel_url']) {
      const back = new URL(form![key])
      assert.equal(back.origin, platform.origin)
      assert.equal(back.searchParams.get('workspaceId'), workspace.id)
      assert.equal(back.searchParams.get('settings'), 'subscription')
    }
    return { url: 'https://stripe.test/checkout' }
  }
  assert.equal((await call(platform, owner, 'start_subscription_checkout', { ...input, organizationId: 'wrong' })).status, 404)
  assert.equal((await call(platform, owner, 'start_subscription_checkout', input)).status, 200)
  assert.equal(requests, 1)
})

test('organization name: an owner renames it on the website; members and assistants cannot', async () => {
  const { db } = await host()
  const platform = platformFor(db)
  const owner = caller(await newAccount(db, 'namer'))
  const [workspace] = ((await call(platform, owner, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces
  const invited = await call(platform, owner, 'create_invitation', { label: 'Colleague', role: 'viewer', days: 7, confirmed: true }, { workspace: workspace.id })
  const colleague = caller(await newAccount(db, 'renamer'))
  await call(platform, colleague, 'accept_invitation', { token: (invited.body as { path: string }).path.slice(6), confirmed: true })

  assert.equal((await call(platform, owner, 'rename_organization', { organizationId: workspace.organizationId, name: '  ' })).status, 400)
  assert.equal((await call(platform, colleague, 'rename_organization', { organizationId: workspace.organizationId, name: 'Taken over' })).status, 403)
  assert.equal((await call(platform, { ...owner, channel: 'panel-claude', principal: 'claude' }, 'rename_organization', { organizationId: workspace.organizationId, name: 'By Claude' })).status, 403)
  assert.deepEqual((await call(platform, owner, 'rename_organization', { organizationId: workspace.organizationId, name: ' Acme Bio ' })).body, { id: workspace.organizationId, name: 'Acme Bio' })
  const names = async (who: typeof owner) => ((await call(platform, who, 'me')).body as { workspaces: { organization: string }[] }).workspaces.map(w => w.organization)
  assert.deepEqual(await names(owner), ['Acme Bio'])
  assert.deepEqual(await names(colleague), ['Acme Bio'])
  const audit = await db.run("select user_id, detail from platform.org_audit where org_id = $1 and action = 'organization.rename'", [workspace.organizationId])
  assert.deepEqual(audit.map(r => [r.user_id, r.detail]), [[owner.userId, { from: "Namer's organization", to: 'Acme Bio' }]])
})

test('Enterprise: an owner asks once and the TrialAgents team is told; the person is told the team will be in touch', async () => {
  const { db } = await host()
  const sent: string[] = []
  const platform = platformFor(db, { sales: message => { sent.push(message) } })
  const owner = caller(await newAccount(db, 'enterprise'))
  const first = await call(platform, owner, 'initialize_account')
  const [workspace] = (first.body as { workspaces: { id: string; organizationId: string }[] }).workspaces
  const input = { workspaceId: workspace.id, organizationId: workspace.organizationId }
  const asked = await call(platform, owner, 'request_enterprise_plan', input)
  assert.equal(asked.status, 200)
  assert.deepEqual(asked.body, { requested: true, email: owner.email })
  assert.equal(sent.length, 1)
  assert.match(sent[0], /Enterprise plan/)
  assert.match(sent[0], new RegExp(owner.email.replace(/[.]/g, '\\.')))
  assert.match(sent[0], /Current plan: free/)
  // a second request the same day tells the person the same, without a second notification
  assert.equal((await call(platform, owner, 'request_enterprise_plan', input)).status, 200)
  assert.equal(sent.length, 1)
  const [audit] = await db.run("select count(*)::int as n from platform.org_audit where org_id = $1 and action = 'enterprise.request'", [workspace.organizationId])
  assert.equal(audit.n, 1)
  // members do not ask for the organization; assistants never do
  const invited = await call(platform, owner, 'create_invitation', { label: 'Colleague', role: 'viewer', days: 7, confirmed: true }, { workspace: workspace.id })
  const member = caller(await newAccount(db, 'enterprise-member'))
  await call(platform, member, 'accept_invitation', { token: (invited.body as { path: string }).path.slice(6), confirmed: true })
  assert.equal((await call(platform, member, 'request_enterprise_plan', { organizationId: workspace.organizationId })).status, 403)
  assert.equal((await call(platform, { ...owner, channel: 'panel-chatgpt', principal: 'chatgpt' }, 'request_enterprise_plan', input)).status, 403)
  assert.equal(sent.length, 1)
})
