// Match Intel's explicit mode and key selection. Neither a test checkout nor
// the daily worker may fall back to another environment's prices or key. Billing also runs on
// Render-managed Postgres (owner decision, 21 December 2026).
export function stripeConfig(env: Record<string, string | undefined> = process.env) {
  const mode = env.STRIPE_MODE?.trim().toLowerCase()
  if (mode !== 'test' && mode !== 'live') return
  const suffix = mode === 'test' ? '_TEST' : ''
  const key = env['STRIPE_SECRET_KEY' + suffix]?.trim()
  const startup = env['PLATFORM_STRIPE_PRICE_STARTUP' + suffix]?.trim()
  const business = env['PLATFORM_STRIPE_PRICE_BUSINESS' + suffix]?.trim()
  // An incomplete price map could downgrade a paying organization to Free.
  if (!key?.startsWith('sk_' + mode + '_') || !startup?.startsWith('price_') ||
      !business?.startsWith('price_') || startup === business) return
  return { key, prices: { startup, business } }
}
