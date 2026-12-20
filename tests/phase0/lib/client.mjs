// Database clients for the phase 0 measurements.
//
// intelClient() gives the client the Intel web service uses. With INTEL_APP_DIR set it is
// Intel's own module (db/index.ts: getSql, then getDb, which is the state production runs
// in); otherwise a client built with the same options and the same type handling.
import path from 'node:path'
import net from 'node:net'
import postgres from 'postgres'

export const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL
  || 'postgres://platform_app:phase0@127.0.0.1:15432/platform_phase0'

const DATE_TYPES = [1082, 1083, 1114, 1184, 1182, 1185, 1115, 1231]
const JSON_TYPES = [114, 3802]

function configureLikeIntel(client) {
  for (const type of DATE_TYPES) {
    client.options.parsers[type] = x => x
    client.options.serializers[type] = x => (x instanceof Date ? x.toISOString() : x)
  }
  for (const type of JSON_TYPES) client.options.serializers[type] = x => (typeof x === 'string' ? x : JSON.stringify(x))
  return client
}

// Nagle's algorithm is on for the sockets postgres.js opens, and it holds back the second
// write of a request until the first is acknowledged: a request above about 1 KB then takes
// two round trips whatever its form (measured, MEASUREMENTS.md). This factory is the one
// change to the shared client that phase 0 found necessary.
export const noDelaySocket = ({ host, port }) => new Promise((resolve, reject) => {
  const socket = net.connect({ host: host[0], port: port[0], noDelay: true })
  socket.once('connect', () => resolve(socket))
  socket.once('error', reject)
})

export async function intelClient(url = DATABASE_URL, { max = 5, noDelay = true } = {}) {
  const sql = await sharedClient(url, max)
  if (noDelay) sql.options.socket = noDelaySocket
  return sql
}

async function sharedClient(url, max) {
  const dir = process.env.INTEL_APP_DIR
  if (dir) {
    process.env.DATABASE_URL = url
    process.env.DATABASE_POOL_SIZE = String(max)
    delete globalThis.intelAgentSql
    delete globalThis.intelAgentDb
    const { tsImport } = await import('tsx/esm/api')
    const module = await tsImport(path.join(dir, 'db/index.ts'), import.meta.url)
    const sql = module.getSql()
    module.getDb()
    sql.fromIntelModule = true
    return sql
  }
  return configureLikeIntel(postgres(url, { max, idle_timeout: 20, connect_timeout: 10, prepare: false, onnotice: () => {} }))
}

// A plain client for set-up work; never used for a measured request.
export function adminClient(url = process.env.PLATFORM_TEST_DATABASE_URL || DATABASE_URL, options = {}) {
  return postgres(url, { max: 2, onnotice: () => {}, ...options })
}

// A TCP proxy in front of the database. It counts flights (a flight is client data that
// follows server data, or the first client data) and can add a delay in each direction.
export async function flightProxy(url = DATABASE_URL, { delayMs = 0 } = {}) {
  const target = new URL(url)
  let wire = []
  const sockets = new Set()
  const forward = (to, data) => (delayMs > 0 ? setTimeout(() => to.writable && to.write(data), delayMs) : to.write(data))
  const server = net.createServer(client => {
    const upstream = net.connect({ port: Number(target.port || 5432), host: target.hostname, noDelay: true })
    sockets.add(client).add(upstream)
    client.setNoDelay(true)
    client.on('data', data => { wire.push('c'); forward(upstream, data) })
    upstream.on('data', data => { wire.push('s'); forward(client, data) })
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
    client.on('error', () => {})
    upstream.on('error', () => {})
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const proxied = new URL(url)
  proxied.hostname = '127.0.0.1'
  proxied.port = String(server.address().port)
  return {
    url: proxied.toString(),
    reset: () => { wire = [] },
    flights: () => wire.reduce((n, d, i) => n + (d === 'c' && (i === 0 || wire[i - 1] === 's') ? 1 : 0), 0),
    close: () => { for (const socket of sockets) socket.destroy(); server.close() },
  }
}

export const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
