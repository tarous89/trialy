import React, { useEffect, useState } from 'react'
import type { Subscription as Details } from '../server/src/account/subscription.js'
import './subscription.css'

type Api = (path: string, method?: string, body?: unknown) => Promise<any>
type Price = NonNullable<Details['price']>
type Plan = Details['plans'][number]
type Key = keyof Details['limits']
const money = (p: Pick<Price, 'amount' | 'currency'>) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency, minimumFractionDigits: 0 }).format(p.amount / 100)
const USAGE: { key: Key; label: string }[] = [
  { key: 'apps', label: 'Apps' },
  { key: 'members', label: 'Team members' },
  { key: 'storage', label: 'File storage' },
  { key: 'externalEmails', label: 'Outside emails today' },
]
// Presentation only: every number on a card comes from the server.
const TAGLINE: Record<string, string> = {
  free: 'Try TrialAgents with a small team.',
  startup: 'For early teams running their first workflows.',
  business: 'For growing biotechs across functions.',
  enterprise: 'For organizations with custom needs.',
}
const FEATURED = 'business'

function amount(key: Key, value: number | null) {
  if (value === null) return 'Unlimited'
  if (key !== 'storage') return value.toLocaleString()
  const unit = value === 0 || value >= 2 ** 30 ? 3 : value >= 2 ** 20 ? 2 : value >= 1024 ? 1 : 0
  return (value / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + ['B', 'KB', 'MB', 'GB'][unit]
}
function features(plan: Plan): string[] {
  const l = plan.limits
  if (plan.id === 'enterprise' || Object.values(l).every(v => v === null)) return [
    'Custom app, member and storage limits',
    'Custom outside email volume',
    'Pricing and terms by agreement',
    'Works in ChatGPT, Claude and the web',
  ]
  return [
    (l.apps === null ? 'Unlimited' : l.apps.toLocaleString()) + ' apps',
    (l.members === null ? 'Unlimited' : l.members.toLocaleString()) + ' team members',
    amount('storage', l.storage) + ' file storage',
    (l.externalEmails === null ? 'Unlimited' : l.externalEmails.toLocaleString()) + ' outside emails a day',
    'Works in ChatGPT, Claude and the web',
  ]
}
const Check = () => <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" /></svg>

export function PlatformSubscription({ api, workspaceId }: { api: Api; workspaceId: string }) {
  const [data, setData] = useState<Details>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ workspaceId })
    const url = new URL(location.href)
    const session = url.searchParams.get('session')
    if (session && url.searchParams.get('checkout') === 'done') params.set('session', session)
    void api('/api/account/subscription?' + params).then((details: Details) => {
      if (!active) return
      setData(details)
      if (params.has('session')) {
        url.searchParams.delete('session')
        url.searchParams.delete('checkout')
        history.replaceState(history.state, '', url)
      }
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [api, workspaceId, retry])

  async function go(action: 'portal' | 'checkout', plan?: string) {
    if (!data || busy) return
    setBusy(plan ?? action)
    setError('')
    try {
      const result = await api('/api/account/subscription/' + action, 'POST', { organizationId: data.organizationId, workspaceId, plan })
      location.assign(result.url)
    } catch (e) {
      setError((e as Error).message)
      setBusy('')
    }
  }

  const current = data?.plans.find(p => p.current)
  const rank = (id: string) => data?.plans.findIndex(p => p.id === id) ?? -1
  function action(plan: Plan) {
    if (plan.current) return <span className="ty-plan-cta ty-plan-cta--current">Current plan</span>
    if (plan.action === 'contact') return <a className="ty-plan-cta" href="mailto:contact@trialagents.com?subject=TrialAgents%20Platform%20Enterprise">Contact us</a>
    if (!plan.action) return <span className="ty-plan-cta ty-plan-cta--muted">{current && rank(plan.id) < rank(current.id) ? 'Included in your plan' : 'Not available'}</span>
    const up = !current || rank(plan.id) > rank(current.id)
    return <button className={'ty-plan-cta' + (up ? ' ty-plan-cta--primary' : '')} disabled={!!busy}
      onClick={() => void go(plan.action === 'portal' ? 'portal' : 'checkout', plan.id)}>
      {busy === plan.id ? 'Opening…' : plan.action === 'portal' ? (up ? 'Switch to ' : 'Change to ') + plan.name : 'Upgrade to ' + plan.name}
    </button>
  }

  return <div className="ty-billing">
    {error && <p role="alert" className="ty-billing-error">{error} {!data && <button className="ty-button" onClick={() => { setError(''); setRetry(n => n + 1) }}>Retry</button>}</p>}
    {!data && !error && <p role="status">Loading subscription…</p>}
    {data && <>
      <section className="ty-billing-summary" aria-label="Current subscription">
        <div className="ty-head">
          <div>
            <small>Current subscription · {data.organization}</small>
            <h2>{data.planName}</h2>
            <p>{data.price ? money(data.price) + ' per month' : data.plan === 'free' ? 'Free' : 'By agreement'}
              {' · '}{data.paymentUnavailable ? 'Payment details are temporarily unavailable'
                : data.upcomingPayment ? 'Next payment ' + money(data.upcomingPayment) + (data.upcomingPayment.date ? ' on ' + new Date(data.upcomingPayment.date * 1000).toLocaleDateString() : '')
                : data.endsAtPeriodEnd ? 'Ends this billing period' : 'No upcoming payment'}</p>
          </div>
          {data.status && <button className="ty-plan-cta" disabled={!!busy} onClick={() => void go('portal')}>{busy === 'portal' ? 'Opening…' : 'Manage billing'}</button>}
        </div>
        <ul className="ty-usage">
          {USAGE.map(({ key, label }) => {
            const used = data.usage[key], max = data.limits[key]
            const share = max ? Math.min(1, used / max) : 0
            return <li key={key}>
              <div><span>{label}</span><strong>{amount(key, used)} <span>/ {amount(key, max)}</span></strong></div>
              <div className={'ty-usage-bar' + (share >= 0.9 ? ' is-full' : share >= 0.75 ? ' is-high' : '')} role="meter" aria-label={label}
                aria-valuemin={0} aria-valuemax={max ?? undefined} aria-valuenow={used}><span style={{ width: (max === null ? 0 : share * 100) + '%' }} /></div>
            </li>
          })}
        </ul>
      </section>
      <section aria-label="Plans">
        <h2 className="ty-billing-heading">Plans</h2>
        <div className="ty-plan-grid">
          {data.plans.map(plan => <article key={plan.id} aria-label={plan.name + ' plan'}
            className={'ty-plan' + (plan.current ? ' is-current' : '') + (plan.id === FEATURED && !plan.current ? ' is-featured' : '')}>
            {plan.current ? <span className="ty-plan-badge">Your plan</span> : plan.id === FEATURED && <span className="ty-plan-badge ty-plan-badge--featured">Most popular</span>}
            <h3>{plan.name}</h3>
            <p className="ty-plan-tagline">{TAGLINE[plan.id] ?? ''}</p>
            <p className="ty-plan-price">{plan.price ? <>{money(plan.price)}<span>/ month</span></> : plan.id === 'enterprise' ? 'Custom' : 'Free'}</p>
            {action(plan)}
            <ul>{features(plan).map(f => <li key={f}><Check />{f}</li>)}</ul>
          </article>)}
        </div>
        <p className="ty-billing-note">Prices exclude applicable taxes. Changes and cancellations are handled securely by Stripe.</p>
      </section>
    </>}
  </div>
}
