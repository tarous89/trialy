import { gallery } from './catalog-gallery.js'
type Json = Record<string, any>

const TEAM = [
  { id: 'none', label: 'Only me', help: 'Share it with people later.' },
  { id: 'viewer', label: 'Team can view', help: 'Everyone in the workspace can open it.' },
  { id: 'editor', label: 'Team can edit', help: 'Everyone in the workspace can add and change records.' },
]
export const image = (id: string) => '/platform-assets/catalog/' + id + '.jpg'
/** The tables a template starts with: an existing one where the server suggests it. */
export const suggested = (t: Json): Json =>
  Object.fromEntries(t.roles.filter((r: Json) => r.choices[0]?.suggested).map((r: Json) => [r.role, r.choices[0].id]))

// Install (one step). Access comes first, then the data the app uses (decision 21 December 2026):
// - a data role with at least one compatible existing table gets a choice (new table, or an existing one);
// - a required role with none is created as a new table, listed without a control;
// - an optional role with none stays unconnected.
export function Install(p: {
  choice: Json; data: Json; links: Json; setLinks: (v: Json) => void; team: string; setTeam: (v: string) => void
  name: string; setName: (v: string) => void; table: string; setTable: (v: string) => void; tool: string; setTool: (v: string) => void
  busy: boolean; error: string; onCancel: () => void; onInstall: () => void
  panel?: boolean      // the assistants' panel: no pictures, and every table says what happens to it
}) {
  const { choice, data, links } = p
  const standard = choice.id === 'standard'
  const ready = !standard || (p.table && p.name.trim())
  const g = standard ? undefined : gallery(choice)
  const all: Json[] = choice.roles ?? []
  const roles = all.filter(r => p.panel || r.choices.length || !r.optional), skipped = all.length - roles.length
  const hasChoice = roles.some(r => r.choices.length)
  return <div className="catalog-install">
    <div className="catalog-install-head">
      {!standard && !p.panel && <img alt="" src={image(choice.id)} />}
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
          <option value="">{p.panel ? (r.optional ? 'Skip' : 'Create') : r.optional ? "Don't connect" : 'Create a new table'}</option>
          {r.choices.map((t: Json) => <option key={t.id} value={t.id}>{p.panel ? (r.readOnly ? 'Reuse for reading' : 'Reuse for editing') + ' · ' + t.label
            : `Use “${t.label}”`}{t.suggested ? ' (suggested)' : ''}</option>)}
        </select> : <span className="catalog-mode catalog-mode--create">{p.panel ? (r.optional ? 'Skip' : 'Create') : 'New table'}</span>}
      </li>)}</ul>
      {skipped > 0 && <p className="catalog-note">{skipped} optional {skipped === 1 ? 'link has' : 'links have'} no matching table yet and will stay unconnected. You can connect {skipped === 1 ? 'it' : 'them'} later.</p>}
    </section>}
    <div className="catalog-actions catalog-install-actions">
      <button className="catalog-button" disabled={p.busy} onClick={p.onCancel}>Cancel</button>
      <button className="catalog-button catalog-button--primary" disabled={p.busy || !ready} onClick={p.onInstall}>{p.busy ? 'Installing…' : 'Install app'}</button>
    </div>
  </div>
}
