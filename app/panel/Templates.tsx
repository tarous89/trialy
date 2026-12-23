import { useState } from 'react'
import { gallery } from '../web/catalog-gallery.js'
import { Install, suggested } from '../web/CatalogInstall.js'
import { approve, openLink, request, useLoad, type Json, type View } from './client.js'
import { Back, Empty, Loading, Problem, Tag } from './parts.js'

const wanted = (t: Json, links: Json) => t.roles.map((r: Json) => [r.role, links[r.role] || null, links[r.role] ? (r.readOnly ? 'read' : 'write') : r.optional ? 'skip' : 'create'].join())

export function Templates({ v, go }: { v: View; go: (v: Json) => void }) {
  const w = v.workspace!
  const { data, error, reload } = useLoad(() => request(w, 'list_app_templates'), [w])
  const [search, setSearch] = useState(''),
    [category, setCategory] = useState('')
  const [links, setLinks] = useState<Json>(),
    [team, setTeam] = useState<string>(v.teamRole ?? 'none'),
    [busy, setBusy] = useState(false),
    [problem, setProblem] = useState<any>()
  if (error) return <Problem error={error} retry={reload} />
  if (!data) return <Loading />
  const chosen: Json | undefined = data.templates.find((t: Json) => t.id === v.templateId)
  const at = (next: Json = {}) => go({ screen: 'templates', ...next })

  if (chosen && v.step === 'install') {
    const now: Json = links ?? v.links ?? suggested(chosen)
    // One press installs exactly what the form shows. If the server prepared anything else, the
    // person gets its review instead.
    const install = async () => {
      setBusy(true)
      setProblem(undefined)
      try {
        const connections = Object.fromEntries(Object.entries(now).filter(([, id]) => id))
        const p = await request(w, 'prepare_workspace_change', { operation: { kind: 'install_app', templateId: chosen.id, connections, teamRole: team } })
        const prepared = p.links.map((l: Json) => [l.role, l.tableId ?? null, l.mode].join())
        if (prepared.sort().join() !== wanted(chosen, now).sort().join() || p.teamRole !== team) return go({ screen: 'reviews', previewId: p.id })
        const { appId } = await approve(w, 'confirm_workspace_change', { previewId: p.id, digest: p.digest, confirmed: true })
        go({ screen: 'done', title: 'App installed', name: chosen.name, appId })
      } catch (e) {
        setProblem(e)
      } finally {
        setBusy(false)
      }
    }
    return (
      <section className="ty-workspace">
        <Back go={() => at({ templateId: chosen.id })}>{chosen.name}</Back>
        <Problem error={problem} />
        <Install
          panel
          choice={chosen}
          data={data}
          links={now}
          setLinks={setLinks}
          team={team}
          setTeam={setTeam}
          name=""
          setName={() => {}}
          table=""
          setTable={() => {}}
          tool=""
          setTool={() => {}}
          busy={busy}
          error=""
          onCancel={() => at({ templateId: chosen.id })}
          onInstall={install}
        />
      </section>
    )
  }
  if (chosen) {
    const g = gallery(chosen)
    return (
      <section>
        <Back go={() => at()}>Templates</Back>
        <h1>{chosen.name}</h1>
        <Tag>{g.category}</Tag>
        <p>{g.summary}</p>
        <div className="actions">
          <button className="primary" disabled={!data.canInstall} onClick={() => at({ templateId: chosen.id, step: 'install' })}>
            Install app
          </button>
          <button onClick={() => openLink('/platform-assets/catalog/' + chosen.id + '.html')}>Preview with sample data</button>
        </div>
        {!data.canInstall && <p className="quiet">Only an organization owner can install apps.</p>}
        {g.features.length > 0 && (
          <>
            <h2>Features</h2>
            <ul>
              {g.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </>
        )}
        <h2>Tables</h2>
        <p className="chips">
          {chosen.roles.map((r: Json) => (
            <Tag key={r.role}>{r.label}</Tag>
          ))}
        </p>
      </section>
    )
  }
  const terms = search.trim().toLowerCase().split(/\s+/)
  const categories = [...new Set<string>(data.templates.map((t: Json) => gallery(t).category))].sort()
  const visible = data.templates.filter((t: Json) => {
    const g = gallery(t)
    return (!category || g.category === category) && terms.every((x) => (t.name + ' ' + g.summary + ' ' + g.features.join(' ')).toLowerCase().includes(x))
  })
  return (
    <section>
      <h1>App templates</h1>
      <p className="quiet">Ready-made apps for biotech teams.{!data.canInstall && ' Only an organization owner can install them.'}</p>
      <input type="search" aria-label="Find a template" placeholder="Search templates" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="chips" role="group" aria-label="Category">
        {['', ...categories].map((c) => (
          <button key={c || 'all'} aria-pressed={category === c} onClick={() => setCategory(c)}>
            {c || 'All'}
          </button>
        ))}
      </div>
      <div className="cards">
        {visible.map((t: Json) => (
          <button className="card" key={t.id} aria-label={'View ' + t.name} onClick={() => at({ templateId: t.id })}>
            <small>{gallery(t).category}</small>
            <b>{t.name}</b>
            <span>{gallery(t).summary}</span>
          </button>
        ))}
      </div>
      {!visible.length && <Empty>No templates match.</Empty>}
    </section>
  )
}
