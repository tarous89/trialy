// What the Subscription page shows (5.4, 14.2 item 9): the organization's plan, its use
// against the four limits and the plans on offer. The server returns every number, so the
// page holds no prices. `plan`, `status`, `price`, `upcomingPayment`, `paymentUnavailable`
// and `checkoutAvailable` are the keys the page read before.
import type { Database } from '../db/database.js'
import type { Billing } from './billing.js'
import { readPlans, type Plan } from './plans.js'

type Money = { amount: number; currency: string; interval: 'month'; intervalCount: 1 }
type Limits = Plan['limits']
export type Subscription = {
  organizationId: string; organization: string
  plan: string; planName: string; status: string | null
  price: Money | null
  upcomingPayment: { amount: number; currency: string; date: number | null } | null
  paymentUnavailable: boolean
  checkoutAvailable: boolean
  endsAtPeriodEnd: boolean
  limits: Limits
  usage: Record<keyof Limits, number>
  plans: { id: string; name: string; price: Money | null; limits: Limits; current: boolean; action: 'checkout' | 'change' | 'contact' | null }[]
}

const money = (plan: Plan | undefined): Money | null =>
  plan && plan.priceCents !== null ? { amount: plan.priceCents, currency: plan.currency, interval: 'month', intervalCount: 1 } : null

export async function readSubscription(db: Database, userId: string, organization: { id: string; name: string }, billing?: Billing): Promise<Subscription> {
  const { current, plans } = await readPlans(db, userId, organization.id)
  const own = plans.find(plan => plan.id === current.plan)
  const subscribed = current.billing?.subscribed === true
  const renews = current.billing?.renewsAt ? Math.floor(new Date(current.billing.renewsAt).getTime() / 1000) : null
  const price = current.plan === 'enterprise' ? null : money(own)
  const sold = (id: string) => (id === 'startup' || id === 'business') && !!billing && (plans.find(p => p.id === id)?.priceCents ?? 0) > 0
  return {
    organizationId: organization.id, organization: organization.name,
    plan: current.plan, planName: own?.name ?? current.plan, status: subscribed ? current.billing!.status : null,
    price,
    // The next payment is the plan's price on the day the period ends, unless the
    // subscription is set to end then. Taxes and credits are shown by Stripe's portal.
    upcomingPayment: subscribed && price && !current.billing!.endsAtPeriodEnd ? { amount: price.amount, currency: price.currency, date: renews } : null,
    paymentUnavailable: false,
    checkoutAvailable: !!billing && (sold('startup') || sold('business')),
    endsAtPeriodEnd: current.billing?.endsAtPeriodEnd === true,
    limits: current.limits, usage: current.usage,
    // Every plan, Free included, so the page can show the whole ladder. Free has no action:
    // moving down from a paid plan is done in Stripe's portal from the current plan's card.
    plans: plans.map(plan => ({
      id: plan.id, name: plan.name, price: money(plan), limits: plan.limits, current: plan.id === current.plan,
      action: plan.id === 'free' ? null : plan.id === 'enterprise' ? 'contact' : current.plan === 'enterprise' || plan.id === current.plan || !sold(plan.id) ? null : subscribed ? 'change' : 'checkout',
    })),
  }
}
