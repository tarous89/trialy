// Organizations, invitations and plans (5.3, 5.4).
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { asWorkspace, closeHost, host, newAccount, newWorkspace } from './host.js'
import { acceptInvitation, createInvitation, listInvitations, readInvitation, revokeInvitation } from '../../app/server/src/account/invitations.js'
import { changePlan, handleStripeEvent, startCheckout, openPortal, PRODUCT, type Billing } from '../../app/server/src/account/billing.js'
import { readPlans, refuseForPlan } from '../../app/server/src/account/plans.js'
import { countFlights } from '../../app/server/src/db/database.js'
import { PlatformError, stateOf } from '../../app/server/src/db/errors.js'

after(closeHost)

const refused = (code: string, details?: Record<string, unknown>) => (error: unknown) => {
  if (!(error instanceof PlatformError) || error.code !== code) return false
  if (details) assert.deepEqual({ ...(error.details as object) }, details)
  return true
}

test('a fourth person cannot join a Free organization', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const invite = () => createInvitation(db, w.owner, w.workspaceId, { label: 'Colleague', role: 'member', days: 7 })
  const second = await newAccount(db, 'second'), third = await newAccount(db, 'third'), fourth = await newAccount(db, 'fourth')
  const a = await invite(), b = await invite(), c = await invite()
  assert.equal((await readInvitation(db, a.token)).state, 'pending')
  assert.deepEqual(await acceptInvitation(db, second.userId, a.token), { orgId: w.orgId, workspaceId: w.workspaceId, role: 'member', alreadyMember: false })
  await acceptInvitation(db, third.userId, b.token)
  // three members: the organization is full
  const limit = { limit: 'members', max: 3, used: 3, plan: 'free' }
  await assert.rejects(acceptInvitation(db, fourth.userId, c.token), refused('plan_limit', limit))
  await assert.rejects(invite(), refused('plan_limit', limit))
  const [{ n }] = await db.run('select count(*)::int as n from platform.org_members where org_id = $1', [w.orgId])
  assert.equal(n, 3)
  assert.equal((await readInvitation(db, c.token)).state, 'pending', 'a refused acceptance does not use the link up')
  // a used link, a member accepting again, a revoked link
  await assert.rejects(acceptInvitation(db, fourth.userId, a.token), refused('invitation_used'))
  await revokeInvitation(db, w.owner, w.workspaceId, c.id)
  await assert.rejects(acceptInvitation(db, second.userId, c.token), refused('invitation_revoked'))
  await assert.rejects(readInvitation(db, 'no-such-token'), refused('not_found'))
  // only an owner manages invitations; the token is never stored
  await assert.rejects(listInvitations(db, second.userId, w.workspaceId), refused('forbidden'))
  await assert.rejects(listInvitations(db, fourth.userId, w.workspaceId), refused('not_found'))
  assert.deepEqual((await listInvitations(db, w.owner, w.workspaceId)).map(i => i.state).sort(), ['accepted', 'accepted', 'revoked'])
  const stored = await db.run('select token_hash from platform.invitations where org_id = $1', [w.orgId])
  assert.ok(stored.every(row => ![a.token, b.token, c.token].includes(String(row.token_hash))))
  // the new member reaches the workspace; on a larger plan a fourth person joins
  const visible = await db.control({ user: second.userId, principal: 'person' }, ["select to_json(current_setting('platform.workspaces')) as r"])
  assert.equal(visible[0], `{${w.workspaceId}}`)
  await db.run("update platform.organizations set plan = 'startup' where id = $1", [w.orgId])
  const d = await invite()
  assert.equal((await acceptInvitation(db, fourth.userId, d.token)).alreadyMember, false)
})

test('an organization always keeps an owner', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  await assert.rejects(db.run("update platform.org_members set role = 'member' where org_id = $1", [w.orgId]), (e: unknown) => stateOf(e) === 'PV014')
  await assert.rejects(db.run('delete from platform.org_members where org_id = $1', [w.orgId]), (e: unknown) => stateOf(e) === 'PV014')
  const other = await newAccount(db, 'coowner')
  await db.run("insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'owner')", [w.orgId, other.userId])
  await db.run('delete from platform.org_members where org_id = $1 and user_id = $2', [w.orgId, w.owner])
})

test('apps, emails to people outside and storage are refused at the limit of the plan, inside the request', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const second = await newWorkspace(db)
  await db.run('update platform.workspaces set org_id = $1 where id = $2', [w.orgId, second.workspaceId])   // a second workspace of the same organization
  const versions = async (workspaceId: string) => (await db.run('select w.access_version + o.access_version as a, w.schema_version as s from platform.workspaces w join platform.organizations o on o.id = w.org_id where w.id = $1', [workspaceId]))[0]
  const request = async (workspaceId: string, statements: string[]) => {
    const v = await versions(workspaceId)
    return db.request({ workspace: workspaceId, user: w.owner, principal: 'person', accessVersion: Number(v.a), schemaVersion: Number(v.s), write: true }, statements)
  }
  const addApp = (workspaceId: string) => request(workspaceId, [
    `with slot as materialized (select platform.claim_app_slot() as n)
     insert into platform.apps(workspace_id, name) select '${workspaceId}', 'App ' || n from slot returning to_json(name) as r`])
  // five apps over the two workspaces, the sixth is refused, each in one flight
  for (let n = 0; n < 5; n++) {
    const workspaceId = n % 2 ? w.workspaceId : second.workspaceId
    const v = await versions(workspaceId)
    const added = await countFlights(() => db.request({ workspace: workspaceId, user: w.owner, principal: 'person', accessVersion: Number(v.a), schemaVersion: Number(v.s), write: true }, [
      `with slot as materialized (select platform.claim_app_slot() as n)
       insert into platform.apps(workspace_id, name) select '${workspaceId}', 'App ' || n from slot returning to_json(name) as r`]))
    assert.equal(added.flights, 1)
  }
  const sixth = await addApp(w.workspaceId).catch(e => e)
  assert.throws(() => refuseForPlan(sixth), refused('plan_limit', { limit: 'apps', max: 5, used: 5, plan: 'free' }))
  // an archived app frees its place
  await asWorkspace(db, w.workspaceId, tx => tx.unsafe('update platform.apps set archived_at = now() where id = (select id from platform.apps limit 1)'))
  await addApp(second.workspaceId)

  // ten emails a day; a send that would pass the limit is refused whole and counts nothing
  await request(w.workspaceId, ['select to_json(platform.claim_external_emails(7)) as r'])
  const over = await request(second.workspaceId, ['select to_json(platform.claim_external_emails(4)) as r']).catch(e => e)
  assert.throws(() => refuseForPlan(over), refused('plan_limit', { limit: 'external_emails', max: 10, used: 7, plan: 'free' }))
  assert.equal((await request(w.workspaceId, ['select to_json(platform.claim_external_emails(3)) as r'])).results[0], 10)
  const eleventh = await request(w.workspaceId, ['select to_json(platform.claim_external_emails(1)) as r']).catch(e => e)
  assert.equal(stateOf(eleventh), 'PV007')
  assert.match(refuseForPlanMessage(eleventh), /^Your Free plan allows 10 emails a day to people outside your organization\.$/)

  // storage: the declared size is checked before any byte is sent, then counted
  const GB = 2 ** 30
  await assert.rejects(request(w.workspaceId, [`select to_json(platform.claim_storage(${GB + 1}, true)) as r`]), (e: unknown) => stateOf(e) === 'PV007')
  await request(w.workspaceId, [`select to_json(platform.claim_storage(${GB - 10})) as r`])
  const full = await request(second.workspaceId, ['select to_json(platform.claim_storage(11)) as r']).catch(e => e)
  assert.throws(() => refuseForPlan(full), refused('plan_limit', { limit: 'storage', max: GB, used: GB - 10, plan: 'free' }))

  // what the Subscription page reads, in one flight
  const read = await countFlights(() => readPlans(db, w.owner, w.orgId))
  assert.equal(read.flights, 1)
  assert.deepEqual(read.value.current.usage, { externalEmails: 10, apps: 5, members: 1, storage: GB - 10 })
  assert.deepEqual(read.value.current.limits, { externalEmails: 10, apps: 5, members: 3, storage: GB })
  assert.deepEqual(read.value.plans.map(p => [p.id, p.priceCents, p.limits.apps]), [['free', 0, 5], ['startup', 19500, 20], ['business', 49500, 100], ['enterprise', null, null]])
  const stranger = await newAccount(db, 'stranger')
  await assert.rejects(readPlans(db, stranger.userId, w.orgId), (e: unknown) => stateOf(e) === 'PV015')
  // Enterprise: the agreed numbers
  await db.run(`update platform.organizations set plan = 'enterprise', plan_limits = '{"maxApps": 6}' where id = $1`, [w.orgId])
  await addApp(w.workspaceId)
  assert.equal(stateOf(await addApp(w.workspaceId).catch(e => e)), 'PV007')
})

function refuseForPlanMessage(error: unknown): string {
  try { refuseForPlan(error) } catch (refusal) { return (refusal as Error).message }
  return ''
}

// A stand-in for Stripe that holds subscriptions and answers like its API.
function fakeStripe() {
  const subscriptions = new Map<string, Record<string, any>>()
  const products = new Set<string>()
  const forms: Record<string, string>[] = []
  const calls: string[] = []
  const billing: Billing = {
    origin: 'https://platform.example.invalid',
    stripe: { request: async (path, form) => {
      calls.push(path)
      if (form) forms.push(form)
      if (path === '/checkout/sessions') return { id: 'cs_1', url: 'https://checkout.example.invalid/cs_1', form }
      if (path === '/billing_portal/sessions') return { url: 'https://portal.example.invalid/' + form?.customer }
      if (path.startsWith('/products')) {
        const id = form?.id ?? path.split('/')[2]
        if (!form && !products.has(id)) throw new Error('no such product')
        if (form) products.add(id)
        return { id }
      }
      const found = subscriptions.get(path.replace('/subscriptions/', ''))
      if (!found) throw new Error('no such subscription')
      if (form) {
        // an item's price changed in place, as Stripe does with price_data
        const product = form['items[0][price_data][product]']
        found.items.data[0].price = { product, unit_amount: Number(form['items[0][price_data][unit_amount]']) }
      }
      return found
    } },
  }
  return { billing, subscriptions, calls, forms }
}

test('a Stripe subscription moves an organization to Startup and its end moves it back to Free, whatever the order of events', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const { billing, subscriptions, calls, forms } = fakeStripe()
  const owner = { userId: w.owner, email: 'owner@example.invalid' }
  const checkout = await startCheckout(db, billing, owner, w.orgId, 'startup')
  assert.match(checkout.url, /^https:\/\/checkout\.example\.invalid\//)
  // the price is set inline from the plan, under a Platform product made once
  const sent = forms.at(-1)!
  assert.deepEqual([sent['line_items[0][price_data][unit_amount]'], sent['line_items[0][price_data][currency]'], sent['line_items[0][price_data][product]']],
    ['19500', 'usd', PRODUCT.startup])
  assert.deepEqual(calls.filter(c => c.startsWith('/products')), ['/products/' + PRODUCT.startup, '/products'])
  const member = await newAccount(db, 'member')
  await db.run("insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'member')", [w.orgId, member.userId])
  await assert.rejects(startCheckout(db, billing, { userId: member.userId, email: member.email }, w.orgId, 'startup'), refused('forbidden'))
  await assert.rejects(startCheckout(db, billing, owner, w.orgId, 'enterprise'), refused('invalid_input'))

  const sub = (status: string, plan: 'startup' | 'business' = 'startup') => ({ id: 'sub_' + w.orgId, status, customer: 'cus_1', metadata: { platform_organization: w.orgId },
    items: { data: [{ id: 'si_1', price: { product: PRODUCT[plan] } }] }, current_period_end: 1800000000, cancel_at_period_end: false })
  const event = (id: string, type: string, object: Record<string, any>) => ({ id: `${id}_${w.orgId}`, type, data: { object } })
  const plan = async () => String((await db.run('select plan from platform.organizations where id = $1', [w.orgId]))[0].plan)

  // the events of one upgrade, delivered in reverse order and twice
  subscriptions.set('sub_' + w.orgId, sub('active'))
  const upgrade = [
    event('evt_1', 'checkout.session.completed', { id: 'cs_1', subscription: 'sub_' + w.orgId, metadata: { platform_organization: w.orgId } }),
    event('evt_2', 'customer.subscription.created', sub('incomplete')),
    event('evt_3', 'customer.subscription.updated', sub('active')),
    event('evt_4', 'invoice.paid', { id: 'in_1', subscription: 'sub_' + w.orgId, subscription_details: { metadata: { platform_organization: w.orgId } } }),
  ]
  for (const e of [...upgrade].reverse()) assert.equal(await handleStripeEvent(db, billing, e), true)
  assert.equal(await plan(), 'startup')
  for (const e of upgrade) await handleStripeEvent(db, billing, e)
  assert.equal(await plan(), 'startup')
  assert.equal((await readPlans(db, w.owner, w.orgId)).current.billing?.subscribed, true)
  assert.match((await openPortal(db, billing, w.owner, w.orgId)).url, /cus_1$/)
  await assert.rejects(startCheckout(db, billing, owner, w.orgId, 'business'), refused('conflict'))

  // a change of plan in the app, then an old "updated" event arriving late
  await assert.rejects(changePlan(db, billing, member.userId, w.orgId, 'business'), refused('forbidden'))
  await assert.rejects(changePlan(db, billing, w.owner, w.orgId, 'enterprise'), refused('invalid_input'))
  assert.deepEqual(await changePlan(db, billing, w.owner, w.orgId, 'business'), { plan: 'business' })
  assert.equal(subscriptions.get('sub_' + w.orgId)!.items.data[0].price.unit_amount, 49500)
  assert.equal(await plan(), 'business')
  await handleStripeEvent(db, billing, event('evt_5', 'customer.subscription.updated', sub('active', 'business')))
  await handleStripeEvent(db, billing, event('evt_late', 'customer.subscription.updated', sub('active', 'startup')))
  assert.equal(await plan(), 'business')

  // the end of the subscription, with the earlier events delivered once more afterwards
  subscriptions.set('sub_' + w.orgId, sub('canceled', 'business'))
  await handleStripeEvent(db, billing, event('evt_6', 'customer.subscription.deleted', sub('canceled', 'business')))
  assert.equal(await plan(), 'free')
  await handleStripeEvent(db, billing, event('evt_7', 'customer.subscription.updated', sub('active')))
  assert.equal(await plan(), 'free')
  assert.equal((await readPlans(db, w.owner, w.orgId)).current.billing?.subscribed, false)
  // nothing is removed when use is above the limit of the plan: the members stay
  assert.equal((await readPlans(db, w.owner, w.orgId)).current.usage.members, 2)
  // an event of another product is not the Platform's
  assert.equal(await handleStripeEvent(db, billing, { id: 'evt_x', type: 'customer.subscription.updated', data: { object: { id: 'sub_other', metadata: { feasibility_workspace: 'x' } } } }), false)
  const log = await db.run("select detail->>'to' as plan from platform.org_audit where org_id = $1 and action = 'plan.change' order by seq", [w.orgId])
  assert.deepEqual(log.map(l => l.plan), ['startup', 'business', 'free'])
})
