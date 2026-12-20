// Billing through Stripe (5.4), on Intel's shared set-up. The Platform never trusts the
// order of webhook events: for any subscription event it reads the subscription's current
// state from Stripe and applies that. Returning from checkout and a daily job run the
// same reconciliation.
import type { Database } from '../db/database.js'
import { fail, forbidden, notFound } from '../db/errors.js'

// The host's Stripe access: GET without a form, POST with one. Answers the parsed body.
export type Stripe = { request: (path: string, form?: Record<string, string>, idempotencyKey?: string) => Promise<Record<string, any>> }
export type Billing = { stripe: Stripe; prices: { startup?: string; business?: string }; origin: string }
type PaidPlan = 'startup' | 'business'

const subscriptionUrl = (billing: Billing, workspaceId?: string) =>
  `${billing.origin}/?tab=access&settings=subscription${workspaceId ? '&workspaceId=' + encodeURIComponent(workspaceId) : ''}`

const LIVE = new Set(['active', 'trialing', 'past_due'])
const METADATA = 'platform_organization'

// The plan a subscription stands for now: the plan whose price it holds while it is
// live; Free when it has ended, is unpaid, or holds a price the Platform does not sell.
function planOf(billing: Billing, subscription: Record<string, any>): 'free' | PaidPlan {
  if (!LIVE.has(String(subscription.status))) return 'free'
  const held = new Set<string>((subscription.items?.data ?? []).map((item: { price?: { id?: string } }) => String(item.price?.id)))
  if (billing.prices.business && held.has(billing.prices.business)) return 'business'
  if (billing.prices.startup && held.has(billing.prices.startup)) return 'startup'
  return 'free'
}

// Reads the subscription from Stripe and makes the organization match it.
export async function reconcileSubscription(db: Database, billing: Billing, subscriptionId: string): Promise<{ orgId: string; plan: string } | null> {
  const subscription = await billing.stripe.request(`/subscriptions/${encodeURIComponent(subscriptionId)}`)
  const orgId = subscription.metadata?.[METADATA]
  if (typeof orgId !== 'string' || !/^[0-9a-f-]{36}$/.test(orgId)) return null
  const plan = planOf(billing, subscription)
  const ended = !LIVE.has(String(subscription.status))
  const state = {
    customer: String(subscription.customer ?? ''), subscription: ended ? undefined : String(subscription.id), status: String(subscription.status),
    currentPeriodEnd: subscription.current_period_end ? new Date(Number(subscription.current_period_end) * 1000).toISOString() : null,
    cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
  }
  return db.transaction(async tx => {
    const [org] = await tx.unsafe('select plan, billing from platform.organizations where id = $1 for update', [orgId])
    if (!org) return null
    // A newer subscription of the same organization is not replaced by the end of an older one.
    const current = (org.billing as { subscription?: string } | null)?.subscription
    if (current && current !== subscription.id && ended) return { orgId, plan: String(org.plan) }
    // Enterprise is set by TrialAgents (scripts/set-plan.mjs) and is not changed from here.
    const next = org.plan === 'enterprise' ? 'enterprise' : plan
    await tx.unsafe('update platform.organizations set plan = $2, billing = $3::jsonb where id = $1', [orgId, next, JSON.stringify(state)])
    if (next !== org.plan) {
      await tx.unsafe("insert into platform.org_audit(org_id, principal, action, detail) values ($1, 'system', 'plan.change', $2::jsonb)",
        [orgId, JSON.stringify({ from: org.plan, to: next, status: state.status })])
    }
    return { orgId, plan: next }
  })
}

// A Stripe event. Each id is applied once; a subscription event of any kind, in any
// order, ends in the subscription's current state. Returns false for events that are not
// the Platform's.
export async function handleStripeEvent(db: Database, billing: Billing, event: { id?: string; type?: string; data?: { object?: Record<string, any> } }): Promise<boolean> {
  const object = event.data?.object ?? {}
  const type = String(event.type ?? '')
  const subscriptionId = type.startsWith('customer.subscription.') ? object.id
    : type === 'checkout.session.completed' || type.startsWith('invoice.') ? object.subscription : undefined
  const ours = object.metadata?.[METADATA] ?? object.subscription_details?.metadata?.[METADATA]
  if (!ours || typeof subscriptionId !== 'string' || !event.id) return false
  const fresh = await db.run('insert into platform.stripe_events(id) values ($1) on conflict do nothing returning id', [String(event.id)])
  if (!fresh.length) return true
  try {
    await reconcileSubscription(db, billing, subscriptionId)
  } catch (error) {
    // not applied: let Stripe deliver it again
    await db.run('delete from platform.stripe_events where id = $1', [String(event.id)])
    throw error
  }
  return true
}

async function ownedOrganization(db: Database, userId: string, orgId: string): Promise<{ billing: { customer?: string; subscription?: string } | null; plan: string }> {
  const [row] = await db.run('select o.plan, o.billing, m.role from platform.organizations o join platform.org_members m on m.org_id = o.id and m.user_id = $2 where o.id = $1', [orgId, userId])
  if (!row) return notFound('Organization not found')
  if (row.role !== 'owner') return forbidden('Only an organization owner can change the subscription')
  return row as never
}

// Starts checkout for one organization. The organization id is set on the subscription
// itself, because later subscription events carry the subscription's metadata.
export async function startCheckout(db: Database, billing: Billing, user: { userId: string; email: string }, orgId: string, plan: string, workspaceId?: string): Promise<{ url: string }> {
  if (plan !== 'startup' && plan !== 'business') fail(400, 'invalid_input', 'Choose the Startup or the Business plan')
  const price = billing.prices[plan as PaidPlan]
  if (!price) fail(503, 'billing_unavailable', 'Subscriptions are not available at the moment')
  const org = await ownedOrganization(db, user.userId, orgId)
  if (org.plan === 'enterprise') fail(409, 'conflict', 'This organization has an Enterprise agreement')
  if (org.billing?.subscription) fail(409, 'conflict', 'This organization already has a subscription. Use Manage subscription to change it.')
  const back = subscriptionUrl(billing, workspaceId)
  const session = await billing.stripe.request('/checkout/sessions', {
    mode: 'subscription', 'line_items[0][price]': price as string, 'line_items[0][quantity]': '1',
    success_url: `${back}&checkout=done&session={CHECKOUT_SESSION_ID}`, cancel_url: back,
    client_reference_id: orgId, [`metadata[${METADATA}]`]: orgId, [`subscription_data[metadata][${METADATA}]`]: orgId,
    ...(org.billing?.customer ? { customer: org.billing.customer } : { customer_email: user.email }),
  })
  if (typeof session.url !== 'string') fail(503, 'billing_unavailable', 'Subscriptions are not available at the moment')
  return { url: session.url }
}

// Returning from checkout: the same reconciliation as the webhook, so the page shows the
// new plan even when the event has not arrived yet.
export async function finishCheckout(db: Database, billing: Billing, userId: string, orgId: string, sessionId: string): Promise<{ plan: string } | null> {
  await ownedOrganization(db, userId, orgId)
  const session = await billing.stripe.request(`/checkout/sessions/${encodeURIComponent(sessionId)}`)
  if (session.metadata?.[METADATA] !== orgId || typeof session.subscription !== 'string') return null
  const result = await reconcileSubscription(db, billing, session.subscription)
  return result && { plan: result.plan }
}

// Changing between Startup and Business, and cancelling, go through Stripe's portal.
export async function openPortal(db: Database, billing: Billing, userId: string, orgId: string, workspaceId?: string): Promise<{ url: string }> {
  const org = await ownedOrganization(db, userId, orgId)
  if (!org.billing?.customer) fail(409, 'conflict', 'This organization has no subscription to manage')
  const session = await billing.stripe.request('/billing_portal/sessions', { customer: org.billing!.customer as string, return_url: subscriptionUrl(billing, workspaceId) })
  if (typeof session.url !== 'string') fail(503, 'billing_unavailable', 'Subscriptions are not available at the moment')
  return { url: session.url }
}

// The daily job: every organization with a subscription is brought in line with Stripe.
export async function reconcileAll(db: Database, billing: Billing): Promise<number> {
  const rows = await db.run("select billing->>'subscription' as subscription from platform.organizations where billing ? 'subscription'")
  let done = 0
  for (const row of rows) { if (await reconcileSubscription(db, billing, String(row.subscription)).catch(() => null)) done++ }
  return done
}
