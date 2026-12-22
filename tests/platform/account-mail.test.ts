// The account emails Intel sends for the Platform, after the checked edits: Platform mail leaves
// from mail.trialagents.com, except the welcome email; every other product keeps its sender. Mock transport only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const intel = process.env.INTEL_APP_CHECKOUT
test('Platform account emails use the mail subdomain and other products do not', { skip: !intel && 'set INTEL_APP_CHECKOUT' }, async t => {
  const { EDITS } = await import(new URL('../../integration/intel-app/edits.mjs', import.meta.url).href)
  const { readFile } = await import('node:fs/promises')
  let source = await readFile(path.join(intel!, 'app/lib/email.ts'), 'utf8')
  for (const e of EDITS.filter((e: { file: string }) => e.file === 'app/lib/email.ts')) {
    if (source.includes(e.marker)) continue
    assert.equal(source.split(e.anchor).length, 2, e.why)
    source = source.replace(e.anchor, () => e.replace ?? (e.before ? e.before + e.anchor : e.anchor + e.after))
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'account-mail-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, 'email.ts'), source)
  await build({ entryPoints: [path.join(dir, 'email.ts')], bundle: true, platform: 'node', format: 'esm', outfile: path.join(dir, 'email.mjs'), logLevel: 'error' })
  const mail = await import(path.join(dir, 'email.mjs'))
  const sent: { from: string; reply_to?: string }[] = [], real = globalThis.fetch, env = { ...process.env }
  t.after(() => { globalThis.fetch = real; process.env = env })
  Object.assign(process.env, { RESEND_API_KEY: 'fixture', AUTH_FROM_EMAIL: 'TrialAgents <hello@trialagents.com>' })
  globalThis.fetch = (async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return Response.json({ id: 'fixture' }) }) as typeof fetch
  const page = (origin: string) => mail.notificationPage(new Request('https://intel.trialagents.com/api/auth/signup', { headers: { host: 'intel.trialagents.com', origin } }))
  assert.equal(mail.signupOrigin(page('https://platform.trialagents.com'))?.app, 'platform')
  assert.equal(mail.signupOrigin(page('https://intel.trialagents.com'))?.app, 'intel')
  assert.equal(mail.signupOrigin(page('https://example.invalid'))?.app, 'intel')
  const connection = (path: string) => 'https://intel.trialagents.com/auth?return_to=' + encodeURIComponent('/oauth/authorize?' + new URLSearchParams({ resource: 'https://mcp.trialagents.com' + path }))
  assert.deepEqual(mail.signupOrigin(connection('/platform/claude')), { app: 'platform', channel: 'claude' })
  const account = { userId: 'u', firstName: 'A', lastName: 'B', email: 'a@example.invalid', source: 'web_signup', createdAt: '' }
  const contact = { name: 'A', email: 'a@example.invalid', message: 'm', interest: 'general', formType: 'support', page: 'https://platform.trialagents.com/' }
  for (const platform of [true, false]) {
    sent.length = 0
    await mail.sendWelcomeEmail({ userId: 'u', email: account.email, firstName: 'A' })
    await mail.sendPasswordResetEmail(account.email, 'https://intel.trialagents.com/reset-password?token=x', platform)
    await mail.sendAccountCreatedNotification({ ...account, page: page(platform ? 'https://platform.trialagents.com' : 'https://intel.trialagents.com') })
    await mail.sendContactNotification({ ...contact, source: platform ? 'platform_app_support' : 'outsource_app_support' })
    assert.deepEqual(sent.map(m => m.from), platform
      ? ['Alex at TrialAgents <alex@trialagents.com>', ...Array(3).fill('TrialAgents <no-reply@mail.trialagents.com>')]
      : ['Alex at TrialAgents <alex@trialagents.com>', ...Array(3).fill('TrialAgents <hello@trialagents.com>')])
    assert.equal(sent[0].reply_to, 'alex@trialagents.com')
  }
})
