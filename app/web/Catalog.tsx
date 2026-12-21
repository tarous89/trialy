import { useState, useEffect, useRef } from 'react'
import { gallery } from './catalog-gallery.js'
import './catalog.css'
type Json = Record<string, any>
type Props = { workspaceId: string; call: (name: string, args: Json) => Promise<any> }

const TEAM = [
  { id: 'none', label: 'Only me', help: 'Share it with people later.' },
  { id: 'viewer', label: 'Team can view', help: 'Everyone in the workspace can open it.' },
  { id: 'editor', label: 'Team can edit', help: 'Everyone in the workspace can add and change records.' },
]
const MODE: Record<string, string> = { create: 'New table', write: 'Existing table', read: 'Existing table · read only', skip: 'Not connected' }
const image = (id: string) => '/platform-assets/catalog/' + id + '.jpg'

// The setup step shows only what the person can actually choose (decision 21 December 2026):
// - a data role with at least one compatible existing table gets a choice;
// - a required role with none is created as a new table, listed in the summary, with no control;
// - an optional role with none stays unconnected, counted in one line;
// - who in the team can use the app is always a choice.
function plan(t: Json) {
  const choose = t.roles.filter((r: Json) => r.choices.length > 0)
  const created = t.roles.filter((r: Json) => !r.choices.length && !r.optional)
  const skipped = t.roles.filter((r: Json) => !r.choices.length && r.optional)
  return { choose, created, skipped }
}

export function Catalog({ workspaceId, call }: Props) {
  const [data, setData] = useState<Json>(), [choice, choose] = useState<Json>(), [review, setReview] = useState<Json>()
  const [preview, setPreview] = useState<Json>()
  const [links, setLinks] = useState<Json>({}), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [team, setTeam] = useState('none'), [search, setSearch] = useState(''), [category, setCategory] = useState('')
  const [table, setTable] = useState(''), [name, setName] = useState(''), [tool, setTool] = useState('tracker')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let live = true
    call('list_app_templates', { workspaceId }).then(r => { if (live) setData(r) }).catch(e => { if (live) setError(e.message) })
    return () => { live = false }
  }, [call, workspaceId])
  useEffect(() => { if (preview) dialog.current?.showModal(); else dialog.current?.close() }, [preview])

  function start(t: Json) {
    setPreview(undefined); setError(''); setReview(undefined); setTeam('none')
    setLinks(Object.fromEntries(t.roles.filter((r: Json) => r.choices[0]?.suggested).map((r: Json) => [r.role, r.choices[0].id])))
    choose(t)
  }
  async function submit() {
    if (!choice || busy) return
    setBusy(true); setError('')
    try {
      if (!review) {
        const operation = { kind: 'install_app', templateId: choice.id, teamRole: team, ...(choice.id === 'standard' ? { tool, tableId: table, name } : { connections: links }) }
        setReview(await call('prepare_workspace_change', { workspaceId, operation }))
      } else {
        const result = await call('confirm_workspace_change', { workspaceId, previewId: review.id, digest: review.digest, confirmed: true })
        location.assign('/apps/' + result.appId + '?workspaceId=' + workspaceId)
      }
    } catch (e: any) { setError(e.message); setReview(undefined) } finally { setBusy(false) }
  }
  function back() { setError(''); if (review) setReview(undefined); else choose(undefined) }

  const terms = search.trim().toLowerCase().split(/\s+/)
  const templates: Json[] = data?.templates ?? []
  const categories = [...new Set(templates.map(t => gallery(t).category))].sort()
  const visible = templates.filter(t => {
    const g = gallery(t)
    return (!category || g.category === category) && terms.every(w => (t.name + ' ' + g.summary + ' ' + g.features.join(' ') + ' ' + g.category).toLowerCase().includes(w))
  })

  if (choice && data) return <section className="catalog-page">
    <button className="catalog-back" disabled={busy} onClick={back}>← {review ? 'Back to setup' : 'App templates'}</button>
    {review ? <Review choice={choice} review={review} busy={busy} error={error} onBack={back} onInstall={submit} />
      : <Setup choice={choice} data={data} links={links} setLinks={setLinks} team={team} setTeam={setTeam}
        name={name} setName={setName} table={table} setTable={setTable} tool={tool} setTool={setTool}
        busy={busy} error={error} onBack={back} onNext={submit} />}
  </section>

  return <section className="catalog-page">
    <div className="catalog-heading ty-head">
      <div><h1>App templates</h1><p>Ready-made apps for biotech teams. Preview one, then set it up in a minute.</p></div>
      <button className="catalog-button" disabled={!data?.canInstall || !data?.tables.length} onClick={() => start({ id: 'standard', name: 'Build from a table', roles: [] })}
        title={data && !data.tables.length ? 'Create a table in Database first' : undefined}>Build from a table</button>
    </div>
    {error && <p role="alert" className="catalog-error">{error}</p>}
    {!data && !error && <p role="status">Loading templates…</p>}
    {data && <>
      {!data.canInstall && <p className="catalog-note">Only an organization owner can set up apps. You can still preview templates.</p>}
      <div className="catalog-toolbar">
        <input type="search" aria-label="Find a template" placeholder="Search templates" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="catalog-chips" role="group" aria-label="Category">
          {['', ...categories].map(c => <button key={c || 'all'} aria-pressed={category === c} onClick={() => setCategory(c)}>{c || 'All'}</button>)}
        </div>
      </div>
      {!visible.length ? <div className="catalog-empty"><h2>No templates match</h2><p>Try another search or category.</p></div>
        : <div className="catalog-grid">{visible.map(t => {
          const g = gallery(t)
          return <article key={t.id} className="catalog-card">
            <button className="catalog-shot" onClick={() => setPreview(t)} aria-label={'Preview ' + t.name}>
              <img loading="lazy" alt="" src={image(t.id)} />
              {g.features.length > 0 && <div className="catalog-features" aria-hidden="true">
                <strong>What's inside</strong>
                <ul>{g.features.map(f => <li key={f}>{f}</li>)}</ul>
              </div>}
            </button>
            <div className="catalog-card-body">
              <small>{g.category}</small>
              <h2>{t.name}</h2>
              <p>{g.summary}</p>
              <div className="catalog-actions">
                <button className="catalog-button" onClick={() => setPreview(t)}>Preview</button>
                <button className="catalog-button catalog-button--primary" disabled={!data.canInstall} onClick={() => start(t)}>Set up</button>
              </div>
            </div>
          </article>
        })}</div>}
    </>}
    <dialog ref={dialog} className="catalog-preview" aria-label={preview ? preview.name + ' preview' : 'Template preview'}
      onCancel={e => { e.preventDefault(); setPreview(undefined) }} onClick={e => { if (e.target === e.currentTarget) setPreview(undefined) }}>
      {preview && (() => {
        const g = gallery(preview)
        return <div className="catalog-preview-inner">
          <div className="ty-head">
            <div><small>{g.category}</small><h2>{preview.name}</h2></div>
            <div className="catalog-actions">
              <button className="catalog-button catalog-button--primary" disabled={!data?.canInstall} onClick={() => start(preview)}>Set up {preview.name}</button>
              <button className="catalog-icon" aria-label="Close preview" onClick={() => setPreview(undefined)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg></button>
            </div>
          </div>
          <div className="catalog-preview-body">
            <img alt={preview.name + ' screenshot'} src={image(preview.id)} />
            <aside>
              <p className="catalog-preview-summary">{g.summary}</p>
              {g.features.length > 0 && <><h3>Features</h3><ul>{g.features.map(f => <li key={f}>{f}</li>)}</ul></>}
              <h3>About</h3>
              <p>{preview.description}</p>
              <p className="catalog-note">Works in TrialAgents, ChatGPT and Claude. Customize it later with your assistant.</p>
            </aside>
          </div>
        </div>
      })()}
    </dialog>
  </section>
}

function Setup(p: {
  choice: Json; data: Json; links: Json; setLinks: (v: Json) => void; team: string; setTeam: (v: string) => void
  name: string; setName: (v: string) => void; table: string; setTable: (v: string) => void; tool: string; setTool: (v: string) => void
  busy: boolean; error: string; onBack: () => void; onNext: () => void
}) {
  const { choice, data, links } = p
  const standard = choice.id === 'standard'
  const { choose, created, skipped } = standard ? { choose: [], created: [], skipped: [] } : plan(choice)
  const newTables = created.length + choose.filter((r: Json) => !r.optional && !links[r.role]).length
  const connected = choose.filter((r: Json) => links[r.role]).length
  const ready = !standard || (p.table && p.name.trim())
  const g = standard ? undefined : gallery(choice)
  return <div className="catalog-setup">
    <div className="catalog-setup-main">
      <div className="ty-head"><h1>Set up {standard ? 'an app from a table' : choice.name}</h1>
        <p>{standard ? 'Pick a table and how to show it.' : choose.length ? 'Choose where this app keeps its data and who can use it.' : 'Choose who can use this app. Its tables are created for you.'}</p></div>
      {p.error && <p role="alert" className="catalog-error">{p.error}</p>}
      {standard && <section className="catalog-panel">
        <h2>App</h2>
        <div className="catalog-fields">
          <label>App name<input value={p.name} maxLength={120} placeholder="e.g. Sample tracker" onChange={e => p.setName(e.target.value)} /></label>
          <label>Table<select value={p.table} onChange={e => p.setTable(e.target.value)}><option value="">Choose a table</option>
            {data.tables.map((t: Json) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
          <label>View<select value={p.tool} onChange={e => p.setTool(e.target.value)}><option value="tracker">Tracker</option><option value="form">Form</option><option value="visualization">Chart</option></select></label>
        </div>
      </section>}
      {choose.length > 0 && <section className="catalog-panel">
        <h2>Data</h2>
        <p className="catalog-help">You already have tables that fit. Connect one to share its records with this app, or start fresh. Existing tables keep their access rules.</p>
        <ul className="catalog-roles">{choose.map((r: Json) => <li key={r.role}>
          <div><strong>{r.label}</strong>
            <small>{r.optional ? 'Optional' : 'Required'}{r.readOnly ? ' · read only' : ''}</small></div>
          <select aria-label={r.label} value={links[r.role] ?? ''} onChange={e => p.setLinks({ ...links, [r.role]: e.target.value })}>
            <option value="">{r.optional ? "Don't connect" : 'Create a new table'}</option>
            {r.choices.map((t: Json) => <option key={t.id} value={t.id}>Use “{t.label}”{t.suggested ? ' (suggested)' : ''}</option>)}
          </select>
        </li>)}</ul>
      </section>}
      <section className="catalog-panel">
        <h2>Team access</h2>
        <div className="catalog-radios" role="radiogroup" aria-label="Team access">{TEAM.map(o =>
          <label key={o.id} className={p.team === o.id ? 'is-checked' : ''}>
            <input type="radio" name="team" value={o.id} checked={p.team === o.id} onChange={() => p.setTeam(o.id)} />
            <span><strong>{o.label}</strong><small>{o.help}</small></span>
          </label>)}</div>
      </section>
    </div>
    <aside className="catalog-summary">
      {!standard && <img alt="" src={image(choice.id)} />}
      <h2>{standard ? p.name.trim() || 'New app' : choice.name}</h2>
      {g && <p>{g.summary}</p>}
      {!standard && <dl>
        <div><dt>New tables</dt><dd>{newTables}</dd></div>
        <div><dt>Connected tables</dt><dd>{connected}</dd></div>
        <div><dt>Team access</dt><dd>{TEAM.find(o => o.id === p.team)?.label}</dd></div>
      </dl>}
      {created.length > 0 && <details><summary>Tables created for this app</summary><p>{created.map((r: Json) => r.label).join(', ')}</p></details>}
      {skipped.length > 0 && <p className="catalog-note">{skipped.length} optional {skipped.length === 1 ? 'link has' : 'links have'} no matching table and will stay unconnected.</p>}
      <button className="catalog-button catalog-button--primary" disabled={p.busy || !ready} onClick={p.onNext}>{p.busy ? 'Preparing…' : 'Review installation'}</button>
      <button className="catalog-button" disabled={p.busy} onClick={p.onBack}>Cancel</button>
    </aside>
  </div>
}

function Review({ choice, review, busy, error, onBack, onInstall }: { choice: Json; review: Json; busy: boolean; error: string; onBack: () => void; onInstall: () => void }) {
  return <div className="catalog-review">
    <div className="ty-head"><h1>Review {review.name}</h1><p>Nothing is created until you install.</p></div>
    {error && <p role="alert" className="catalog-error">{error}</p>}
    <section className="catalog-panel">
      <dl className="catalog-review-list">
        <div><dt>App</dt><dd>{review.name}</dd></div>
        <div><dt>Team access</dt><dd>{TEAM.find(o => o.id === review.teamRole)?.label ?? review.teamRole}</dd></div>
      </dl>
      <h2>Data</h2>
      <ul className="catalog-review-links">{review.links.map((l: Json) => <li key={l.role}>
        <span>{choice.roles?.find((r: Json) => r.role === l.role)?.label ?? l.label}</span>
        <span className={'catalog-mode catalog-mode--' + l.mode}>{MODE[l.mode] ?? l.mode}{l.mode === 'write' || l.mode === 'read' ? ': ' + l.label : ''}</span>
      </li>)}</ul>
    </section>
    <div className="catalog-actions">
      <button className="catalog-button" disabled={busy} onClick={onBack}>Back</button>
      <button className="catalog-button catalog-button--primary" disabled={busy} onClick={onInstall}>{busy ? 'Installing…' : 'Install app'}</button>
    </div>
  </div>
}
