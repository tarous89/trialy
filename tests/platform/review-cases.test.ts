// The directory review cases (docs/plugins/REVIEW.md) against a real install: the sample data
// loads through the assistants' own tool, gives the answers the cases expect, and an
// installation proposed by an assistant creates nothing until a person approves it.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { host, closeHost, asWorkspace, newAccount } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { route } from '../../app/server/src/router/route.js'
import type { Caller, Request as Op } from '../../app/server/src/router/types.js'
const { platformHttp } = await import('../../mcp/' + 'http.mjs')
after(closeHost)

for (const name of ['chatgpt', 'claude'])
  test(name + ': the review data answers the cases and an install waits for a person', async () => {
    const { db } = await host(), platform = platformFor(db), user = caller(await newAccount(db))
    await call(platform, user, 'initialize_account')
    const audience = 'https://mcp.trialagents.com/platform/' + name
    const handle = platformHttp({ host: name, audience, readWidget: async () => '<html></html>',
      authorize: async () => ({ ...user, id: user.userId }), run: (who: Caller, r: Op) => route(platform, who, r, e => console.error(e)) })
    const raw = async (tool: string, args: object) => {
      const res = await handle(new Request(audience, { method: 'POST',
        headers: { authorization: 'Bearer t', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) }))
      const text = await res.text()
      return JSON.parse(text.split('\n').find((l: string) => l.startsWith('data:'))?.slice(5) ?? text).result
    }
    const ok = async (tool: string, args: object) => {
      const r = await raw(tool, args)
      assert.ok(!r.isError, tool + ' ' + JSON.stringify(r.structuredContent).slice(0, 400))
      return r.structuredContent
    }
    const { workspace } = await ok('open_workspace', {})
    // Row security hides these rows outside the workspace, so count them from inside it.
    const count = async (table: 'apps' | 'tables' | 'email_outbox') =>
      Number((await asWorkspace(db, workspace, tx => tx.unsafe(`select count(*) n from platform.${table} where workspace_id=$1`, [workspace])))[0].n)
    const approve = async (p: { id: string; digest: string }) => {
      const r = await call(platform, user, 'confirm_workspace_change', { previewId: p.id, digest: p.digest, confirmed: true }, { workspace })
      assert.equal(r.status, 200, JSON.stringify(r.body))
      return (r.body as { appId: string }).appId
    }
    // Set-up: the preinstalled app and its sample data.
    const appId = await approve(await ok('templates', { workspace, templateId: 'life.pipeline-radar' }))
    const seed = JSON.parse((await readFile('docs/plugins/review-data.json', 'utf8')).replaceAll('APP_ID', appId))
    await ok('save_records', { workspace, changes: seed.changes, requestKey: seed.requestKey })
    await ok('save_records', { workspace, changes: seed.changes, requestKey: seed.requestKey })
    const assets = { app: appId, role: 'pipelineradar.assets' }
    const rows = async () => (await ok('query_records', { workspace, table: assets, limit: 50 })).rows as any[]
    const all = await rows()
    assert.equal(all.length, 7, 'a repeated load adds nothing')
    const value = (r: any, k: string) => (r.values ?? r.data ?? r)[k]
    const names = (f: (r: any) => boolean) => all.filter(f).map(r => value(r, 'name')).sort()
    const day = (r: any) => String(value(r, 'next_milestone_on')).slice(0, 10)
    const rival = (r: any) => !value(r, 'own') && value(r, 'phase') !== 'discontinued'
    // P1
    await ok('open_app', { workspace, appId })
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
    await ok('save_records', { workspace, requestKey: 'p4', changes: [{ kind: 'update_record', table: assets, id: target.id,
      expectedVersion: target.version ?? target._version, values: { next_milestone_on: '2027-09-01' } }] })
    const later = await rows()
    assert.equal(day(later.find(r => r.id === target.id)), '2027-09-01')
    assert.deepEqual(later.filter(r => r.id !== target.id).map(r => JSON.stringify(r)).sort(), all.filter(r => r.id !== target.id).map(r => JSON.stringify(r)).sort())
    // P5 and N1: a proposal lists the tables, installs nothing, and the model cannot approve it.
    const before = [await count('apps'), await count('tables')]
    assert.equal(before[0], 1)
    const unchanged = async () => assert.deepEqual([await count('apps'), await count('tables')], before)
    const proposal = await ok('templates', { workspace, templateId: 'life.project-oversight' })
    assert.match(JSON.stringify(proposal), /Plan items/)
    await unchanged()
    const confirm = { previewId: proposal.id, digest: proposal.digest, confirmed: true }
    assert.ok((await raw('confirm_workspace_change', { workspace, ...confirm })).isError)
    const direct = await raw('platform_workspace_request', { workspace, op: 'confirm_workspace_change', input: confirm })
    assert.equal(direct.structuredContent.error, 'approval_required')
    await unchanged()
    const programs = await approve(proposal)
    await ok('open_app', { workspace, appId: programs })
    assert.equal(await count('apps'), 2)
    assert.ok(await count('tables') > before[1])
    // N3: nothing in these cases queued an email.
    assert.equal(await count('email_outbox'), 0)
  })
