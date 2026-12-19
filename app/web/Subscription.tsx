import React, { useEffect, useState } from 'react'
import type { Subscription as Details } from '../server/src/account/subscription.js'

type Api = (path: string, method?: string, body?: unknown) => Promise<any>
type Price = NonNullable<Details['price']>
const money = (p: Pick<Price, 'amount' | 'currency'>) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency, minimumFractionDigits: 0 }).format(p.amount / 100)
const labels = {
  externalEmails: 'Emails to outside recipients today',
  apps: 'Apps',
  members: 'Team members',
  storage: 'File storage',
}
const keys = Object.keys(labels) as Array<keyof typeof labels>
function value(key: keyof typeof labels, amount: number | null) {
  if (amount === null) return 'Custom'
  if (key !== 'storage') return amount.toLocaleString()
  const unit = amount === 0 || amount >= 2 ** 30 ? 3 : amount >= 2 ** 20 ? 2 : amount >= 1024 ? 1 : 0
  return (amount / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + ['B', 'KB', 'MB', 'GB'][unit]
}

export function PlatformSubscription({ api, workspaceId }: { api: Api; workspaceId: string }) {
  const [data, setData] = useState<Details>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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
    setBusy(true)
    setError('')
    try {
      const result = await api('/api/account/subscription/' + action, 'POST', { organizationId: data.organizationId, workspaceId, plan })
      location.assign(result.url)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return <>
    <section className="ty-settings-card" aria-label="Current subscription">
      <h2>Current subscription</h2>
      {data ? <>
        <h3>{data.planName}</h3>
        <p>{data.organization}</p>
        <dl className="ty-subscription-details">
          <div><dt>Price</dt><dd>{data.price ? money(data.price) + ' / month' : data.plan === 'free' ? 'Free' : 'By agreement'}</dd></div>
          <div><dt>Upcoming payment</dt><dd>{data.paymentUnavailable ? 'Payment details are temporarily unavailable.'
            : data.upcomingPayment ? money(data.upcomingPayment) + (data.upcomingPayment.date ? ' on ' + new Date(data.upcomingPayment.date * 1000).toLocaleDateString() : '')
            : data.endsAtPeriodEnd ? 'Ends this billing period' : 'No upcoming payment'}</dd></div>
          {keys.map(key => <div key={key}><dt>{labels[key]}</dt><dd>{value(key, data.usage[key])} / {value(key, data.limits[key])}</dd></div>)}
        </dl>
        {data.status && <button className="ty-button" disabled={busy} onClick={() => void go('portal')}>Manage subscription</button>}
      </> : !error && <p>Loading subscription…</p>}
      {error && <p role="alert">{error} {!data && <button className="ty-button" onClick={() => { setError(''); setRetry(n => n + 1) }}>Retry</button>}</p>}
    </section>
    {data?.plans.map(plan => <section key={plan.id} className="ty-settings-card" aria-label={plan.name + ' subscription'}>
      <h2>{plan.name}{plan.current && ' · Current plan'}</h2>
      <div className="ty-subscription-offer">
        <div><p className="ty-subscription-price">{plan.price ? <>{money(plan.price)} <span>/ month</span></> : 'By agreement'}</p></div>
        <ul>{keys.map(key => <li key={key}>{value(key, plan.limits[key])} {key === 'externalEmails' ? 'emails to outside recipients per day' : labels[key].toLowerCase()}</li>)}</ul>
      </div>
      {plan.action && <div className="ty-actions">
        {plan.action === 'contact' ? <a className="ty-button" href="mailto:contact@trialagents.com?subject=TrialAgents%20Platform%20Enterprise">Contact us</a>
          : <button className="ty-button ty-button--primary" disabled={busy}
            onClick={() => void go(plan.action === 'portal' ? 'portal' : 'checkout', plan.id)}>
            {busy ? 'Opening…' : plan.action === 'portal' ? 'Manage subscription' : 'Upgrade to ' + plan.name}
          </button>}
      </div>}
    </section>)}
  </>
}
