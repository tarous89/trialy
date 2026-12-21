// Match Intel's explicit mode and key selection: the same STRIPE_MODE and secret key as
// Intel's other paid apps. Prices are set inline from platform.plans (billing.ts), so there is
// no Platform price to configure. Neither a test checkout nor the daily worker may fall back
// to another environment's key. Billing also runs on Render-managed Postgres.
export function stripeConfig(env: Record<string, string | undefined> = process.env) {
  const mode = env.STRIPE_MODE?.trim().toLowerCase()
  if (mode !== 'test' && mode !== 'live') return
  const key = env['STRIPE_SECRET_KEY' + (mode === 'test' ? '_TEST' : '')]?.trim()
  if (!key?.startsWith('sk_' + mode + '_')) return
  return { key }
}
