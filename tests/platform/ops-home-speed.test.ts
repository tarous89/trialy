// Home is the hottest read (section 20: two flights at most, p95 60 ms; 120 ms for an
// account of 50 workspaces). This measures it on seeded accounts and prints the numbers;
// it asserts the flights, and the times only against the budget lines.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { countFlights, type Database } from '../../app/server/src/db/database.js'
import { createOrganization, createWorkspace } from '../../app/server/src/workspace/provision.js'
import { closeHost, host, newAccount, newTable, person } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { newApp, newProject } from './ops-home-scenario.js'

// The budget lines hold when this file runs alone (PLATFORM_TEST_SPEED=1, as the measurement run
// does). Inside the whole suite other files load the same database, so there only the numbers print.
const BUDGETS = process.env.PLATFORM_TEST_SPEED === '1'

after(closeHost)

// An account that owns an organization of some workspaces, each with projects and apps.
async function seed(db: Database, workspaces: number, apps: number) {
  const account = await newAccount(db, 'speed')
  const orgId = await createOrganization(db, { name: 'Speed', ownerUserId: account.userId })
  const ids: string[] = []
  for (let w = 0; w < workspaces; w++) {
    const workspaceId = await createWorkspace(db, { orgId, name: `Workspace ${w + 1}` }, person(account.userId))
    ids.push(workspaceId)
    const projects = [await newProject(db, workspaceId, 'Programme'), await newProject(db, workspaceId, 'Operations')]
    const share = Math.floor(apps / workspaces) + (w < apps % workspaces ? 1 : 0)
    const table = share > 0 ? await newTable(db, { workspaceId, owner: account.userId }, { key: 'studies', label: 'Studies', columns: [{ key: 'title', label: 'Title', kind: 'text' }, { key: 'phase', label: 'Phase', kind: 'text' }] }) : null
    for (let i = 0; i < share; i++) {
      await newApp(db, workspaceId, { name: `App ${w + 1}.${i + 1}`, kind: i % 2 ? 'code' : 'tracker', projectId: projects[i % 2], createdBy: account.userId },
        i % 2 ? [] : [{ role: 'studies', tableId: table!.id, columns: table!.columnIds }])
    }
  }
  return { who: caller(account), ids }
}

async function measure(label: string, rounds: number, run: () => Promise<{ status: number }>) {
  for (let i = 0; i < 20; i++) await run()
  const times: number[] = []
  for (let i = 0; i < rounds; i++) {
    const started = performance.now()
    assert.equal((await run()).status, 200)
    times.push(performance.now() - started)
  }
  times.sort((a, b) => a - b)
  const at = (q: number) => Number(times[Math.min(times.length - 1, Math.floor(times.length * q))].toFixed(2))
  const result = { p50: at(0.5), p95: at(0.95), max: at(1) }
  console.log(`# speed ${label}: p50 ${result.p50} ms, p95 ${result.p95} ms, max ${result.max} ms over ${rounds} reads`)
  return result
}

test('Home on an account of 3 workspaces and 40 apps', async () => {
  const { db } = await host(), platform = platformFor(db)
  const { who } = await seed(db, 3, 40)
  const home = await countFlights(() => call(platform, who, 'read_account_home'))
  const body = home.value.body as { resources: { id: string; workspaceId: string }[]; total: number }
  assert.deepEqual([home.flights, body.total], [1, 40])
  assert.equal((await countFlights(() => call(platform, who, 'check_account_home'))).flights, 1)
  const read = await measure('read_account_home, 3 workspaces, 40 apps', 500, () => call(platform, who, 'read_account_home'))
  const check = await measure('check_account_home, 3 workspaces, 40 apps', 500, () => call(platform, who, 'check_account_home'))
  const cards = body.resources.filter(r => r.workspaceId === body.resources[0].workspaceId).slice(0, 12).map(r => ({ workspaceId: r.workspaceId, id: r.id }))
  assert.ok(cards.length >= 6)
  await measure(`read_home_snapshots, ${cards.length} cards of one workspace`, 200, () => call(platform, who, 'read_home_snapshots', { items: cards }))
  if (BUDGETS) assert.ok(read.p95 < 60 && check.p95 < 60, 'section 20: p95 60 ms')
})

test('Home on an account of 50 workspaces', async () => {
  const { db } = await host(), platform = platformFor(db)
  const { who } = await seed(db, 50, 100)
  const home = await countFlights(() => call(platform, who, 'read_account_home', { limit: 100 }))
  assert.deepEqual([home.flights, (home.value.body as { total: number }).total], [1, 100])
  const read = await measure('read_account_home, 50 workspaces, 100 apps', 200, () => call(platform, who, 'read_account_home'))
  const check = await measure('check_account_home, 50 workspaces', 200, () => call(platform, who, 'check_account_home'))
  if (BUDGETS) assert.ok(read.p95 < 120 && check.p95 < 120, 'section 20: p95 120 ms for 50 workspaces')
})
