// Start the same two independent reads as the old website before React loads.
// Adoption, expiration and retry are handled by src/shared/early-reads.ts.
;(function () {
  if (location.pathname !== '/') return
  const early = window.__trialyEarly = {}
  function read(key, op, input) {
    early[key] = { started: Date.now(), result: fetch('/api/platform', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, input, requestId: crypto.randomUUID() }),
    }).then(async r => r.ok ? { ok: true, value: await r.json() } : { ok: false }).catch(() => ({ ok: false })) }
  }
  read('me:{}', 'me', {})
  const tab = new URLSearchParams(location.search).get('tab')
  const home = { kind: 'all', limit: 20, offset: 0, projectId: '', query: '', sort: 'updated' }
  if (!tab || tab === 'home') read('home:' + JSON.stringify(home), 'read_account_home', home)
})()
