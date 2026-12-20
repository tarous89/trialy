// The same entry runs under Intel's deferred worker supervisor and in the
// isolated build smoke test. Each lane owns exactly one PostgreSQL connection.
import { Worker, workerData } from 'node:worker_threads'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

const root = new URL(
  existsSync(new URL('../app/lib/platform/server/', import.meta.url))
    ? '../app/lib/platform/server/'
    : '../dist/platform/server/',
  import.meta.url,
)
const load = (path) => import(new URL('src/' + path + '.mjs', root))
const postgres = createRequire(root.href + 'package.json')('postgres')
const { Database } = await load('db/database')
const { databaseGuard, platformLogin } = await load('db/activation')
const sql = postgres(platformLogin() ?? process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {}, idle_timeout: 20 })
for (const type of [114, 3802]) sql.options.serializers[type] = (v) => (typeof v === 'string' ? v : JSON.stringify(v))
const db = new Database(sql)
const check = databaseGuard(db)
const once = process.argv.includes('--once')
let heavy,
  stop = false
process.once('SIGTERM', () => {
  stop = true
})

async function run() {
  await check()
  if (workerData?.lane === 'extract') {
    const { extractOne } = await load('services/extraction')
    const {applyPendingSchema}=await load('database/plans')
    await applyPendingSchema(db)
    while (!stop) {
      await check()
      if (!(await extractOne(db))) break
    }
    return
  }
  if (!process.env.DATABASE_URL) throw Error('Database URL required')
  const { applySchema } = await load('workspace/provision')
  await applySchema(db)
  const { maintain, measure } = await load('services/maintenance')
  const { deliverOne, applyEvents } = await load('services/mail')
  const { runExchangeJobs } = await load('exchange/worker')
  const { backgroundCall } = await load('services/dispatch')
  const { reconcileAll } = await load('account/billing')
  const { stripeConfig } = await load('account/stripe-config')
  const tasks = new Set()
  let day = '',
    daily
  do {
    await check()
    const started = Date.now()
    const stats = await maintain(db)
    if (+stats.email || +stats.extraction)
      console.warn('[platform] overdue jobs', Number(stats.email), Number(stats.extraction))
    if (stats.heavy && !heavy) {
      heavy = new Worker(new URL(import.meta.url), {
        workerData: { lane: 'extract' },
        resourceLimits: { maxOldGenerationSizeMb: 192 },
      })
      heavy.on('error', () => console.error('[platform] extraction interrupted'))
      heavy.on('exit', () => {
        heavy = undefined
      })
    }
    await applyEvents(db)
    await runExchangeJobs(db, () => console.error('[platform] exchange job interrupted'))
    for (let n = tasks.size; n < 4; n++) {
      const task = backgroundCall(db)
        .catch(() => console.error('[platform] connector job interrupted'))
        .finally(() => tasks.delete(task))
      tasks.add(task)
    }
    const today = new Date().toISOString().slice(0, 10)
    if (!once && today !== day && !daily) {
      day = today
      daily = (async () => {
        await measure(db)
        const { expireSchema } = await load('database/retention')
        await expireSchema(db)
        const config = stripeConfig()
        if (config)
          await reconcileAll(db, {
            prices: config.prices,
            origin: 'https://platform.trialagents.com',
            stripe: {
              async request(path) {
                const r = await fetch('https://api.stripe.com/v1' + path, {
                  headers: { Authorization: 'Bearer ' + config.key },
                  signal: AbortSignal.timeout(15000),
                })
                if (!r.ok) throw Error('Stripe unavailable')
                return r.json()
              },
            },
          })
      })()
        .catch(() => console.error('[platform] daily job incomplete'))
        .finally(() => {
          daily = undefined
        })
    }
    for (let n = 0; n < 50 && Date.now() - started < 14000 && (await deliverOne(db)); n++) {}
    if (once || stop) break
    await delay(Math.max(0, 15000 - (Date.now() - started)))
  } while (!stop)
  await Promise.all([...tasks, daily])
}
try {
  await run()
} catch {
  // Do not leak driver error details to the supervisor or shared process logs.
  throw new Error('Platform worker unavailable')
} finally {
  await sql.end({ timeout: 5 })
}
