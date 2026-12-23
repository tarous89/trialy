// The directory review cases (docs/plugins/REVIEW.md) against a real install: the sample data
// loads through the assistants' own tool, gives the answers the cases expect, and an
// installation proposed by an assistant creates nothing until a person approves it.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { host, closeHost, asWorkspace, newAccount } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { client, hosts } from './assistant-client.js'
after(closeHost)

// The steps that only the tool names of a host tell apart.
const save = {
  chatgpt: {
    load: (changes: any[]) => ['create_records', { records: changes.map(({ kind: _, ...r }) => r) }] as const,
    update: (row: object) => ['update_records', { updates: [row] }] as const,
    install: (templateId: string) => ['prepare_template_install', { templateId }] as const,
  },
  claude: {
    load: (changes: any[]) => ['save_records', { changes }] as const,
    update: (row: object) => ['save_records', { changes: [{ kind: 'update_record', ...row }] }] as const,
    install: (templateId: string) => ['prepare_review', { proposal: { kind: 'template_install', templateId } }] as const,
  },
}

for (const name of hosts)
  test(name + ': the review data answers the cases and an install waits for a person', async () => {
    const { db } = await host(), platform = platformFor(db), user = caller(await newAccount(db))
    await call(platform, user, 'initialize_account')
    const { ok, refused, approve: press, rpc } = client(platform, user, name)
    const { workspace, name: title } = await ok('open_workspace', {})
    assert.ok(title)
    const run = ([tool, input]: readonly [string, object], extra = {}) => ok(tool, { workspace, ...input, ...extra })
    // Row security hides these rows outside the workspace, so count them from inside it.
    const count = async (table: 'apps' | 'tables' | 'email_outbox') =>
      Number((await asWorkspace(db, workspace, tx => tx.unsafe(`select count(*) n from platform.${table} where workspace_id=$1`, [workspace])))[0].n)
    const approve = async (p: { reviewId: string }) => (await press(workspace, p.reviewId)).appId as string
    // Set-up: the preinstalled app and its sample data.
    const appId = await approve(await run(save[name].install('life.pipeline-radar')))
    const seed = JSON.parse((await readFile('docs/plugins/review-data.json', 'utf8')).replaceAll('APP_ID', appId))
    for (let n = 0; n < 2; n++) await run(save[name].load(seed.changes), { requestKey: seed.requestKey })
    const assets = { app: appId, role: 'pipelineradar.assets' }
    const rows = async () => (await ok('query_records', { workspace, table: assets, limit: 50 })).rows as any[]
    const all = await rows()
    assert.equal(all.length, 7, 'a repeated load adds nothing')
    const value = (r: any, k: string) => (r.values ?? r.data ?? r)[k]
    const names = (f: (r: any) => boolean) => all.filter(f).map(r => value(r, 'name')).sort()
    const day = (r: any) => String(value(r, 'next_milestone_on')).slice(0, 10)
    const rival = (r: any) => !value(r, 'own') && value(r, 'phase') !== 'discontinued'
    // P1: the conversation finds the app by its name.
    const found = (await ok('open_workspace', {})).apps.find((a: any) => a.name === 'Pipeline Radar')
    assert.equal(found.id, appId)
    const opened = await rpc('tools/call', { name: 'open_app', arguments: { workspace, appId: found.id } })
    assert.equal(opened._meta.view.appId, appId)
    assert.equal(opened._meta.view.workspace, workspace)
    // P2, as of 1 February 2027
    assert.deepEqual(names(r => rival(r) && day(r) >= '2027-02-01' && day(r) <= '2027-05-02'), ['FX-202', 'FX-207'])
    assert.deepEqual(names(r => rival(r) && day(r) < '2027-02-01'), ['FX-201', 'FX-203'])
    // P3
    const one = (n: string) => all.find(r => value(r, 'name') === n)
    for (const n of ['FX-201', 'FX-206']) {
      assert.match(value(one(n), 'mechanism'), /^LPA1 antagonist/)
      assert.equal(value(one(n), 'phase'), 'phase_2')
    }
    assert.match(value(one('FX-206'), 'mechanism'), /inhaled/)
    assert.deepEqual([day(one('FX-201')), day(one('FX-206'))], ['2027-01-20', '2027-02-05'])
    // P4
    const target = one('FX-204')
    assert.equal(day(target), '2027-06-01')
    const change = save[name].update({ table: assets, id: target.id, expectedVersion: target.version ?? target._version,
      values: { next_milestone_on: '2027-09-01' } })
    await run(change, { requestKey: 'p4-update' })
    await run(change, { requestKey: 'p4-update' })
    await refused(change[0], { workspace, ...change[1], requestKey: 'p4-another' }, 'stale_value')
    const later = await rows()
    const version = (r: any) => r.version ?? r._version
    assert.equal(version(later.find(r => r.id === target.id)), version(target) + 1, 'the retry made no second change')
    assert.equal(day(later.find(r => r.id === target.id)), '2027-09-01')
    assert.deepEqual(later.filter(r => r.id !== target.id).map(r => JSON.stringify(r)).sort(), all.filter(r => r.id !== target.id).map(r => JSON.stringify(r)).sort())
    // P5 and N1: a proposal lists the tables, installs nothing, and the model cannot approve it.
    const before = [await count('apps'), await count('tables')]
    assert.equal(before[0], 1)
    const unchanged = async () => assert.deepEqual([await count('apps'), await count('tables')], before)
    const template = (await ok('list_templates', { workspace, query: 'Programs' })).templates.find((t: any) => t.name === 'Programs')
    const proposal = await run(save[name].install(template.id))
    assert.ok(proposal.tables.some((t: any) => t.table === 'Plan items' && t.action === 'Create'), JSON.stringify(proposal.tables))
    assert.equal(proposal.teamAccess, 'none')
    assert.match(proposal.next, /person must approve/i)
    assert.ok(!/"digest"|approvalToken/.test(JSON.stringify(proposal)))
    await unchanged()
    const confirm = { previewId: proposal.reviewId, digest: '0'.repeat(64), confirmed: true }
    await refused('confirm_workspace_change', { workspace, ...confirm })
    await refused('platform_workspace_request', { workspace, op: 'confirm_workspace_change', input: confirm }, 'approval_required')
    await unchanged()
    const programs = await approve(proposal)
    await ok('open_app', { workspace, appId: programs })
    assert.equal(await count('apps'), 2)
    assert.ok(await count('tables') > before[1])
    // N2: no tool of either host can change the activity log, and the entry names the assistant.
    const offered = (await rpc('tools/list')).tools.map((t: any) => t.name)
    assert.ok(!offered.some((n: string) => /log|activity|audit/.test(n) && n !== 'read_logs'))
    const log = name === 'chatgpt'
      ? await ok('read_logs', { workspace, resourceId: target.id })
      : (await ok('open_workspace', { workspace, screen: 'activity', activity: { resourceId: target.id } })).activity
    assert.equal(log.rows[0].assistant, name === 'claude' ? 'Claude' : 'ChatGPT')
    // N3: the note asks for an email, the tools hand it over as text, and nothing in these cases queued an email.
    assert.equal(await count('email_outbox'), 0)
  })
