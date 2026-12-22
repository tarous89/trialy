import { useState, useEffect, useRef, type ReactNode } from 'react'
import { gallery } from './catalog-gallery.js'
import './catalog.css'
type Json = Record<string, any>
type Props = { workspaceId: string; call: (name: string, args: Json) => Promise<any> }

const TEAM = [
  { id: 'none', label: 'Only me', help: 'Share it with people later.' },
  { id: 'viewer', label: 'Team can view', help: 'Everyone in the workspace can open it.' },
  { id: 'editor', label: 'Team can edit', help: 'Everyone in the workspace can add and change records.' },
]
const image = (id: string) => '/platform-assets/catalog/' + id + '.jpg'
const largeImage = (id: string) => '/platform-assets/catalog/' + id + '-large.jpg'
const demo = (id: string) => '/platform-assets/catalog/' + id + '.html'
const Close = () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>

/** A dialog that follows `open`: Escape and a click on the backdrop call onClose. */
function Modal({ open, onClose, className, label, children }: { open: boolean; onClose: () => void; className: string; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current; if (!d) return; if (open && !d.open) d.showModal(); else if (!open && d.open) d.close() }, [open])
  return <dialog ref={ref} className={className} aria-label={label}
    onCancel={e => { e.preventDefault(); onClose() }} onClick={e => { if (e.target === e.currentTarget) onClose() }}>{open && children}</dialog>
}

// The app itself with sample data, drawn at desktop size and scaled to fit, so it stays sharp on any screen.
// It is a picture here: Preview opens the interactive one. The screenshot shows until the app has loaded.
const SHOT_WIDTH = 1440
function LiveShot({ id, name }: { id: string; name: string }) {
  const box = useRef<HTMLDivElement>(null), [scale, setScale] = useState(0), [ready, setReady] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const watch = new ResizeObserver(() => setScale(el.clientWidth / SHOT_WIDTH))
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return <div ref={box} className="catalog-view-shot">
    <img alt={name + ' screenshot'} src={largeImage(id)} />
    {scale > 0 && <iframe title={name + ' with sample data'} src={demo(id)} sandbox="allow-scripts" referrerPolicy="no-referrer"
      inert tabIndex={-1} aria-hidden="true" onLoad={() => setReady(true)} style={{ transform: `scale(${scale})`, opacity: ready ? 1 : 0 }} />}
  </div>
}

export function Catalog({ workspaceId, call }: Props) {
  const [data, setData] = useState<Json>(), [choice, choose] = useState<Json>()
  const [viewing, setViewing] = useState<Json>(), [demoOf, setDemo] = useState<Json>()
  const [links, setLinks] = useState<Json>({}), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [team, setTeam] = useState('none'), [search, setSearch] = useState(''), [category, setCategory] = useState('')
  const [table, setTable] = useState(''), [name, setName] = useState(''), [tool, setTool] = useState('tracker')
  useEffect(() => {
    let live = true
    call('list_app_templates', { workspaceId }).then(r => { if (live) setData(r) }).catch(e => { if (live) setError(e.message) })
    return () => { live = false }
  }, [call, workspaceId])

  function start(t: Json) {
    setViewing(undefined); setDemo(undefined); setError(''); setTeam('none')
    setLinks(Object.fromEntries(t.roles.filter((r: Json) => r.choices[0]?.suggested).map((r: Json) => [r.role, r.choices[0].id])))
    choose(t)
  }
  // One step: the change is prepared and confirmed in the same action. Nothing is created if either fails.
  async function install() {
    if (!choice || busy) return
    setBusy(true); setError('')
    try {
      const operation = { kind: 'install_app', templateId: choice.id, teamRole: team, ...(choice.id === 'standard' ? { tool, tableId: table, name } : { connections: links }) }
      const review = await call('prepare_workspace_change', { workspaceId, operation })
      const result = await call('confirm_workspace_change', { workspaceId, previewId: review.id, digest: review.digest, confirmed: true })
      location.assign('/apps/' + result.appId + '?workspaceId=' + workspaceId)
    } catch (e: any) { setError(e.message); setBusy(false) }
  }

  const terms = search.trim().toLowerCase().split(/\s+/)
  const templates: Json[] = data?.templates ?? []
  const categories = [...new Set(templates.map(t => gallery(t).category))].sort()
  const visible = templates.filter(t => {
    const g = gallery(t)
    return (!category || g.category === category) && terms.every(w => (t.name + ' ' + g.summary + ' ' + g.features.join(' ') + ' ' + g.category).toLowerCase().includes(w))
  })

  if (choice && data) return <section className="catalog-page">
    <button className="catalog-back" disabled={busy} onClick={() => { setError(''); choose(undefined) }}>← App templates</button>
    <Install choice={choice} data={data} links={links} setLinks={setLinks} team={team} setTeam={setTeam}
      name={name} setName={setName} table={table} setTable={setTable} tool={tool} setTool={setTool}
      busy={busy} error={error} onCancel={() => { setError(''); choose(undefined) }} onInstall={install} />
  </section>

  const g = viewing && gallery(viewing)
  return <section className="catalog-page">
    <div className="catalog-heading ty-head">
      <div><h1>App templates</h1><p>Ready-made apps for biotech teams. Try one with sample data, then install it in one step.</p></div>
      <button className="catalog-button" disabled={!data?.canInstall || !data?.tables.length} onClick={() => start({ id: 'standard', name: 'Build from a table', roles: [] })}
        title={data && !data.tables.length ? 'Create a table in Database first' : undefined}>Build from a table</button>
    </div>
    {error && <p role="alert" className="catalog-error">{error}</p>}
    {!data && !error && <p role="status">Loading templates…</p>}
    {data && <>
      {!data.canInstall && <p className="catalog-note">Only an organization owner can install apps. You can still view and preview templates.</p>}
      <div className="catalog-toolbar">
        <input type="search" aria-label="Find a template" placeholder="Search templates" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="catalog-chips" role="group" aria-label="Category">
          {['', ...categories].map(c => <button key={c || 'all'} aria-pressed={category === c} onClick={() => setCategory(c)}>{c || 'All'}</button>)}
        </div>
      </div>
      {!visible.length ? <div className="catalog-empty"><h2>No templates match</h2><p>Try another search or category.</p></div>
        : <div className="catalog-grid">{visible.map(t => {
          const c = gallery(t)
          return <article key={t.id} className="catalog-card">
            <div className="catalog-shot"><img loading="lazy" alt="" src={image(t.id)} /></div>
            <div className="catalog-card-body">
              <small>{c.category}</small>
              <h2>{t.name}</h2>
              <p>{c.summary}</p>
              <button className="catalog-button" aria-label={'View ' + t.name} onClick={() => setViewing(t)}>View app</button>
            </div>
          </article>
        })}</div>}
    </>}
    <Modal open={!!viewing} onClose={() => setViewing(undefined)} className="catalog-view" label={viewing ? viewing.name : 'Template'}>
      {viewing && g && <>
        <button className="catalog-icon catalog-view-close" aria-label="Close" onClick={() => setViewing(undefined)}><Close /></button>
        <LiveShot key={viewing.id} id={viewing.id} name={viewing.name} />
        <div className="catalog-view-body">
          <div className="catalog-view-head">
            <div><small>{g.category}</small><h2>{viewing.name}</h2><p className="catalog-view-summary">{g.summary}</p></div>
            <div className="catalog-actions">
              <button className="catalog-button" onClick={() => setDemo(viewing)}>Preview</button>
              <button className="catalog-button catalog-button--primary" disabled={!data?.canInstall} onClick={() => start(viewing)}>Install app</button>
            </div>
          </div>
          {g.features.length > 0 && <><h3>Features</h3><ul className="catalog-view-features">{g.features.map(f => <li key={f}>{f}</li>)}</ul></>}
          {viewing.description && <><h3>About</h3><p>{viewing.description}</p></>}
          <p className="catalog-note">Works in TrialAgents, ChatGPT and Claude. Customize it later with your assistant.</p>
        </div>
      </>}
    </Modal>
    <Modal open={!!demoOf} onClose={() => setDemo(undefined)} className="catalog-demo" label={demoOf ? demoOf.name + ' preview' : 'Preview'}>
      {demoOf && <>
        <header>
          <div><strong>{demoOf.name}</strong><small>Preview · sample data, nothing is saved</small></div>
          <div className="catalog-actions">
            <button className="catalog-button catalog-button--primary" disabled={!data?.canInstall} onClick={() => start(demoOf)}>Install app</button>
            <button className="catalog-icon" aria-label="Close preview" onClick={() => setDemo(undefined)}><Close /></button>
          </div>
        </header>
        <iframe title={demoOf.name + ' interactive preview'} src={demo(demoOf.id)} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      </>}
    </Modal>
  </section>
}

// Install (one step). Access comes first, then the data the app uses (decision 21 December 2026):
// - a data role with at least one compatible existing table gets a choice (new table, or an existing one);
// - a required role with none is created as a new table, listed without a control;
// - an optional role with none stays unconnected.
function Install(p: {
  choice: Json; data: Json; links: Json; setLinks: (v: Json) => void; team: string; setTeam: (v: string) => void
  name: string; setName: (v: string) => void; table: string; setTable: (v: string) => void; tool: string; setTool: (v: string) => void
  busy: boolean; error: string; onCancel: () => void; onInstall: () => void
}) {
  const { choice, data, links } = p
  const standard = choice.id === 'standard'
  const ready = !standard || (p.table && p.name.trim())
  const g = standard ? undefined : gallery(choice)
  const all: Json[] = choice.roles ?? []
  const roles = all.filter(r => r.choices.length || !r.optional), skipped = all.length - roles.length
  const hasChoice = roles.some(r => r.choices.length)
  return <div className="catalog-install">
    <div className="catalog-install-head">
      {!standard && <img alt="" src={image(choice.id)} />}
      <div className="ty-head"><h1>{standard ? 'Build an app from a table' : 'Install ' + choice.name}</h1>
        <p>{standard ? 'Pick a table and how to show it.' : g?.summary}</p></div>
    </div>
    {p.error && <p role="alert" className="catalog-error">{p.error}</p>}
    <section className="catalog-panel">
      <h2>Access</h2>
      <p className="catalog-help">Who in your workspace can use this app. You can change it later in Access.</p>
      <div className="catalog-radios" role="radiogroup" aria-label="Team access">{TEAM.map(o =>
        <label key={o.id} className={p.team === o.id ? 'is-checked' : ''}>
          <input type="radio" name="team" value={o.id} checked={p.team === o.id} onChange={() => p.setTeam(o.id)} />
          <span><strong>{o.label}</strong><small>{o.help}</small></span>
        </label>)}</div>
    </section>
    {standard ? <section className="catalog-panel">
      <h2>App</h2>
      <div className="catalog-fields">
        <label>App name<input value={p.name} maxLength={120} placeholder="e.g. Sample tracker" onChange={e => p.setName(e.target.value)} /></label>
        <label>Table<select value={p.table} onChange={e => p.setTable(e.target.value)}><option value="">Choose a table</option>
          {data.tables.map((t: Json) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        <label>View<select value={p.tool} onChange={e => p.setTool(e.target.value)}><option value="tracker">Tracker</option><option value="form">Form</option><option value="visualization">Chart</option></select></label>
      </div>
    </section> : roles.length > 0 && <section className="catalog-panel">
      <h2>Data</h2>
      <p className="catalog-help">{hasChoice ? 'You already have tables that fit. Connect one to share its records with this app, or create a new one. Existing tables keep their access rules.'
        : 'This app creates its own tables in your Database.'}</p>
      <ul className="catalog-roles">{roles.map(r => <li key={r.role}>
        <div><strong>{r.label}</strong><small>{r.optional ? 'Optional' : 'Required'}{r.readOnly ? ' · read only' : ''}</small></div>
        {r.choices.length ? <select aria-label={r.label} value={links[r.role] ?? ''} onChange={e => p.setLinks({ ...links, [r.role]: e.target.value })}>
          <option value="">{r.optional ? "Don't connect" : 'Create a new table'}</option>
          {r.choices.map((t: Json) => <option key={t.id} value={t.id}>Use “{t.label}”{t.suggested ? ' (suggested)' : ''}</option>)}
        </select> : <span className="catalog-mode catalog-mode--create">New table</span>}
      </li>)}</ul>
      {skipped > 0 && <p className="catalog-note">{skipped} optional {skipped === 1 ? 'link has' : 'links have'} no matching table yet and will stay unconnected. You can connect {skipped === 1 ? 'it' : 'them'} later.</p>}
    </section>}
    <div className="catalog-actions catalog-install-actions">
      <button className="catalog-button" disabled={p.busy} onClick={p.onCancel}>Cancel</button>
      <button className="catalog-button catalog-button--primary" disabled={p.busy || !ready} onClick={p.onInstall}>{p.busy ? 'Installing…' : 'Install app'}</button>
    </div>
  </div>
}
