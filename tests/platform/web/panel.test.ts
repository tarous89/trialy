// Both built panels in a real browser, at desktop and phone width, against the real server.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium, type Browser } from 'playwright'
import { host, closeHost, newAccount, person, asWorkspace } from '../host.js'
import { platformFor, caller, call } from '../router-host.js'
import { homeScenario } from '../ops-home-scenario.js'
import { client, hosts, privateTool, type Host } from '../assistant-client.js'
import { openPanel, type Size } from './panel-host.js'
import { createOrganization, createWorkspace } from '../../../app/server/src/workspace/provision.js'
import { upload } from '../../../app/server/src/services/documents.js'
import { extractOne } from '../../../app/server/src/services/extraction.js'

const { invoke } = await import('../../../mcp/' + 'tools.mjs')
let browser: Browser
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.PLATFORM_CHROMIUM || undefined, args: ['--disable-features=IsolateSandboxedIframes'] })
})
after(async () => {
  await browser.close()
  await closeHost()
})
const origin = 'https://platform.trialagents.com'
const install = (name: Host, templateId: string) =>
  name === 'chatgpt' ? (['prepare_template_install', { templateId }] as const) : (['prepare_review', { proposal: { kind: 'template_install', templateId } }] as const)
const other = (name: Host) => (name === 'claude' ? /ChatGPT/ : /Claude/)

for (const name of hosts)
  for (const size of ['desktop', 'phone'] as Size[]) {
    test(`${name} ${size}: every screen, with the person's place kept in its links`, async () => {
      const { db } = await host()
      const s = await homeScenario(db)
      const { platform, owner, at, w: workspace, tables } = s
      const api = client(platform, owner, name)
      const web = async (op: string, input: object) => {
        const r = await call(platform, owner, op, { ...input }, at)
        assert.ok(r.status < 400, op + JSON.stringify(r.body))
        return r.body as any
      }
      const approved = async (operation: any) => {
        const p = await web('prepare_workspace_change', { operation })
        return web('confirm_workspace_change', { previewId: p.id, digest: p.digest, confirmed: true })
      }
      const body = Buffer.from('Enrollment closes in March 2027. The interim readout follows in May.')
      const { uploadId } = await web('begin_document_upload', { name: 'Development plan.txt', mime: 'text/plain', size: body.length, aiReadable: true })
      await upload({ db, platform, session: person(owner.userId), caller: owner, requestId: randomUUID(), workspaceId: workspace }, { uploadId, action: 'part', offset: 0 }, body)
      const { versionId } = await web('preview_document_upload', { uploadId })
      for (let n = 0; n < 20 && (await extractOne(db)); n++) {}
      const { groupId } = await approved({ kind: 'create_exchange_group', config: { title: 'Site feasibility questions', summary: 'Please answer by the end of the month.', typeId: tables.companies.id, fields: ['name'] } })
      const { exchanges } = await approved({ kind: 'invite_exchange', groupId, days: 30, recipients: [{ emails: ['site-one@example.invalid'], name: 'Dr. Example', company: 'Example Clinic' }] })
      await approved({ kind: 'reply_exchange', exchangeId: exchanges[0].id, body: 'The deadline is 1 March.' })

      const p = await openPanel(browser, name, size, api.tool)
      const { frame, button, shot, menu, errors } = p
      await p.show(await api.tool('open_workspace', { workspace }))
      await button(/Open Study tracker/).waitFor()
      await shot('home')
      await menu('Apps')
      await shot('apps')

      // Database: search, edit, a newer version from someone else, duplicates.
      await menu('Database')
      await shot('database')
      await button(/^Companies/).click()
      await button(/Edit Synthetic Company 01/).waitFor()
      await shot('table')
      assert.equal(await p.link('Open app'), `${origin}/?workspaceId=${workspace}&tab=database&tableId=${tables.companies.id}`)
      await frame.getByLabel('Search records').fill('Company 01')
      await button('Show').click()
      await frame.getByText('1 record', { exact: true }).waitFor()
      await button(/Edit Synthetic Company 01/).click()
      await frame.getByLabel('Headcount').fill('42')
      await frame.getByText('Changed: Headcount').waitFor()
      const row = (await api.ok('query_records', { workspace, table: tables.companies.id, search: 'Company 01' })).rows[0]
      await web('save_records', { requestKey: randomUUID(), changes: [{ kind: 'update_record', table: tables.companies.id, id: row.id, expectedVersion: row.version, values: { headcount: 77 } }] })
      await button('Save').click()
      await frame.getByText('Someone changed this record').waitFor()
      await shot('conflict')
      const stored = async () => (await api.ok('query_records', { workspace, table: tables.companies.id, ids: [row.id] })).rows[0].data.headcount
      assert.equal(await stored(), 77, 'the newer value was not overwritten')
      await button('Keep my edit and check again').click()
      await button('Save').click()
      await frame.getByText('Saved: Headcount').waitFor()
      assert.equal(await stored(), 42)
      await button('Add record').click()
      await frame.getByLabel(/^Name/).fill('Synthetic Company 01')
      await button('Save').click()
      await frame.getByText('Record added').waitFor()
      await button('Find duplicates').click()
      await frame.getByText('Synthetic Company 01 · 2 records').waitFor()
      await shot('duplicates')

      await menu('Documents')
      await frame.getByLabel('Search document text').fill('readout')
      await button('Search').click()
      await frame.locator('mark').first().waitFor()
      await shot('documents')
      await button(/Development plan/).click()
      await frame.getByLabel('Exact quotation').fill('closes in March 2027')
      await button('Check').click()
      await frame.getByText('Found on page 1.').waitFor()
      await frame.getByLabel('Exact quotation').fill('closes in April')
      await button('Check').click()
      await frame.getByText('These exact words are not in this version.').waitFor()
      await shot('document')
      assert.equal(await p.link('Open original on website'), `${origin}/api/platform/file/document/${versionId}?workspaceId=${workspace}`)

      await menu('Exchange')
      await button(/Site feasibility questions/).click()
      await frame.getByText('Example Clinic').waitFor()
      await shot('exchange')
      await button('Messages').click()
      await frame.getByText('The deadline is 1 March.').waitFor()
      await button('Emails').click()
      await frame.getByText('Queued', { exact: true }).first().waitFor()
      await shot('exchange-emails')

      await menu('Activity')
      await frame.locator('.ty-log-card').first().waitFor()
      await shot('activity')
      await menu('Connectors')
      await shot('connectors')
      await menu('Reviews')
      await frame.getByText('Nothing is waiting for you.').waitFor()

      // The conversation learns which screen the person looks at.
      const said = JSON.stringify(await p.context())
      assert.ok(said.includes(tables.companies.id) && said.includes(groupId) && said.includes(workspace))
      assert.doesNotMatch(await p.text(), other(name))
      assert.deepEqual(errors, [])
      await p.page.close()
    })

    test(`${name} ${size}: install from the catalog, approve, decline, archive and a plan limit`, async () => {
      const { db } = await host(),
        platform = platformFor(db),
        user = caller(await newAccount(db))
      const api = client(platform, user, name)
      const p = await openPanel(browser, name, size, api.tool)
      const { frame, button, shot, menu, errors } = p
      // An account without a workspace gets one only when the person asks for it.
      await p.show(await api.tool('open_workspace', {}))
      await button('Create workspace').waitFor()
      await shot('no-workspace')
      assert.equal((await api.ok('open_workspace', {})).workspaces.length, 0)
      await button('Create workspace').click()
      await frame.getByText('No apps yet.').waitFor()
      const { workspace } = await api.ok('open_workspace', {})
      const count = async (table: string) => Number((await asWorkspace(db, workspace, (tx) => tx.unsafe(`select count(*) n from platform.${table} where workspace_id=$1`, [workspace])))[0].n)

      await menu('Templates')
      assert.equal(await frame.locator('.card').count(), 16)
      await shot('templates')
      await frame.getByLabel('Find a template').fill('pipeline')
      await button('View Pipeline Radar').click()
      await shot('template')
      assert.equal(await p.link('Preview with sample data'), origin + '/platform-assets/catalog/life.pipeline-radar.html')
      await button('Install app').click()
      await frame.getByRole('heading', { name: 'Install Pipeline Radar' }).waitFor()
      assert.ok(await frame.getByLabel(/Only me/).isChecked())
      await shot('install')
      assert.equal(await count('apps'), 0, 'looking installs nothing')
      await button('Install app').click()
      await frame.getByText('App installed', { exact: true }).waitFor()
      assert.equal(await count('apps'), 1)
      await button('Open Pipeline Radar').click()
      await frame.locator('iframe[aria-busy=false]').waitFor()
      await shot('app')

      // The assistant proposes Deal Radar. The drawer shows the tables, and the person may change them first.
      const [tool, input] = install(name, 'life.deal-radar')
      const proposal = await api.tool(tool, { workspace, ...input })
      const before = [await count('apps'), await count('tables')]
      await p.show(proposal)
      await button('Approve and install').waitFor()
      await shot('review')
      const reviewText = await p.text()
      assert.match(reviewText, /Deal Radar events · Create/)
      assert.match(reviewText, /Only me/)
      await button('Change access or tables').click()
      await frame.getByRole('heading', { name: 'Install Deal Radar' }).waitFor()
      await shot('install-reuse')
      assert.ok(await frame.getByRole('option', { name: /Reuse for/ }).count(), 'a table that fits can be reused')
      assert.deepEqual([await count('apps'), await count('tables')], before)
      await menu('Reviews')
      await button(/Install app/).click()
      await button('Decline').click()
      await frame.getByText('Nothing is waiting for you.').waitFor()
      assert.deepEqual([await count('apps'), await count('tables')], before)

      const again = await api.tool(tool, { workspace, ...input })
      await p.show(again)
      const from = p.ops.length
      await button('Approve and install').click()
      await frame.getByText('App installed', { exact: true }).waitFor()
      assert.deepEqual(p.ops.slice(from).filter((o) => !/^(list|read)_/.test(o)), ['begin_approval', 'confirm_workspace_change'])
      assert.equal(await count('apps'), 2)

      const draft = {
        name: 'Trial notes',
        requestKey: randomUUID(),
        manifest: { manifest: 2, runtime: 'native', entry: 'index.html', scope: 'workspace', roles: [] },
        files: { 'index.html': '<p>Notes</p>' },
      }
      // The test server has an address of its own. The panel opens no other site than the platform.
      await p.show(JSON.parse(JSON.stringify(await api.tool('write_app_draft', { workspace, ...draft })).replaceAll('https://platform.test', origin)))
      assert.match(await p.link('Open draft on website'), /\/apps\/[0-9a-f-]+\?workspaceId=[0-9a-f-]+&draft=/)
      await button('Approve and publish').click()
      await frame.getByText('App published', { exact: true }).waitFor()
      await button('View apps').click()
      await button('Open Trial notes').click()
      await frame.getByText('This app opens on the website').waitFor()
      await shot('custom-app')
      // Archiving is a review as well, and nothing but the app goes.
      await frame.getByText('App settings').click()
      await button('Archive app').click()
      await button('Approve change').click()
      await frame.getByText('App archived', { exact: true }).waitFor()
      assert.equal((await api.ok('open_workspace', {})).apps.length, 2)

      // A refusal from the plan names the limit and the settings page, never a price or a purchase.
      const limit = await openPanel(browser, name, size, async (t, args) =>
        args.op === 'prepare_workspace_change' ? invoke(name, t, args, async () => ({ status: 402, body: { error: 'plan_limit', message: 'Your Free plan allows 5 apps.', details: { price: 1 } } }), origin) : api.tool(t, args))
      await limit.show(await api.tool('open_workspace', { workspace, screen: 'templates' }))
      await limit.button('View Runway').click()
      await limit.button('Install app').click()
      await limit.frame.getByRole('heading', { name: 'Install Runway' }).waitFor()
      await limit.button('Install app').click()
      assert.equal(await limit.link('Open account settings'), origin + '/?tab=access&settings=account')
      assert.doesNotMatch(await limit.text(), /price|checkout|upgrade|\$/i)
      await limit.shot('limit')
      await limit.page.close()
      assert.doesNotMatch(await p.text(), other(name))
      assert.deepEqual(errors, [])
      await p.page.close()
    })
  }

for (const name of hosts)
  for (const size of ['desktop', 'phone'] as Size[])
    test(`${name} ${size} catalog: all 16 apps open and name this assistant only`, async () => {
      const { db } = await host(),
        platform = platformFor(db),
        user = caller(await newAccount(db))
      const api = client(platform, user, name)
      const p = await openPanel(browser, name, size, api.tool)
      let n = 0
      const orgId = await createOrganization(db, { name: 'Catalog', ownerUserId: user.userId })
      const spaces = [await createWorkspace(db, { orgId, name: 'Catalog' }, user)]
      const templates = ((await call(platform, user, 'list_app_templates', {}, { workspace: spaces[0] })).body as any).templates
      assert.equal(templates.length, 16)
      for (const t of templates) {
        // Several workspaces keep this inside the plan's number of apps.
        if (n && n % 4 === 0) spaces.push(await createWorkspace(db, { orgId: await createOrganization(db, { name: 'Catalog ' + n, ownerUserId: user.userId }), name: 'Catalog ' + n }, user))
        const workspace = spaces.at(-1)!
        const op = async (o: string, input: object) => {
          const r = await call(platform, user, o, { ...input }, { workspace })
          assert.equal(r.status, 200, t.name + JSON.stringify(r.body))
          return r.body as any
        }
        const made = await op('prepare_workspace_change', { operation: { kind: 'install_app', templateId: t.id, connections: {} } })
        const { appId } = await op('confirm_workspace_change', { previewId: made.id, digest: made.digest, confirmed: true })
        await p.show(await api.tool('open_app', { workspace, appId }))
        await p.frame.getByRole('heading', { name: t.name, level: 1, exact: true }).waitFor()
        await p.frame.locator('iframe[aria-busy=false]').waitFor()
        assert.equal(await p.frame.getByRole('alert').count(), 0, t.name)
        const text = await p.frame.frameLocator('iframe').locator('body').innerText()
        assert.ok(text.trim().length > 40, t.name + ' shows its screen: ' + text)
        assert.doesNotMatch(text, other(name), t.name)
        await p.shot('app-' + t.id.replace('life.', ''))
        n++
      }
      assert.deepEqual(p.errors, [])
      await p.page.close()
    })

for (const name of hosts)
  test(name + ': two workspaces are never mixed up, and an expired approval changes nothing', async () => {
    const { db } = await host()
    const s = await homeScenario(db)
    const { platform, owner, w: workspace } = s
    assert.ok((await call(platform, owner, 'create_workspace', { name: 'Second workspace' })).status < 400)
    const api = client(platform, owner, name)
    const [tool, input] = install(name, 'life.pipeline-radar')
    const p = await openPanel(browser, name, 'phone', api.tool, 'dark')
    await p.show(await api.tool('open_workspace', {}))
    await p.button(/Second workspace/).waitFor()
    await p.shot('choose-workspace')
    await p.button(/My account/).click()
    await p.button(/Open Study tracker/).waitFor()
    await p.button(/Switch workspace/).click()
    await p.button(/Second workspace/).click()
    await p.frame.getByText('No apps yet.').waitFor()
    assert.doesNotMatch(await p.text(), /Study tracker/)
    assert.match(JSON.stringify((await p.context()).at(-1)), /Second workspace/)

    await p.show(await api.tool(tool, { workspace, ...input }))
    await p.button('Approve and install').waitFor()
    await p.shot('review-dark')
    const apps = async () => (await api.ok('open_workspace', { workspace })).apps.length
    const before = await apps()
    await asWorkspace(db, workspace, (tx) => tx.unsafe("update platform.previews set expires_at=now()-interval '1 second' where workspace_id=$1", [workspace]))
    await p.button('Approve and install').click()
    await p.frame.getByRole('alert').waitFor()
    assert.equal(await apps(), before)
    assert.ok(p.ops.every((o) => typeof o === 'string'))
    assert.equal((await api.tool(privateTool, { workspace, op: 'create_workspace' })).isError, true)
    assert.deepEqual(p.errors, [])
    await p.page.close()
  })
