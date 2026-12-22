import { useState } from 'react'
import { hostName, openLink, request, useLoad, websiteUrl, type Json, type View } from './client.js'
import { Back, Empty, LEVEL, Loading, Problem, Tag, when } from './parts.js'
import { LogCard } from '../../src/shared/LogsPanel.js'

type Props = { v: View; go: (v: Json) => void }

/** Which workspace. The assistant asks the same question in the conversation. */
export function Workspaces({ workspaces, current, choose, create, busy }: { workspaces: Json[]; current?: string | null; choose: (w: Json) => void; create: () => void; busy: boolean }) {
  if (!workspaces.length)
    return (
      <section>
        <h1>Create your workspace</h1>
        <p>Your account has no workspace yet. A workspace keeps your apps and their shared records together.</p>
        <button className="primary" disabled={busy} onClick={create}>
          {busy ? 'Creating…' : 'Create workspace'}
        </button>
      </section>
    )
  return (
    <section>
      <h1>Choose a workspace</h1>
      <p className="quiet">Everything you open or change next stays in the workspace you choose.</p>
      {workspaces.map((w) => (
        <button className="row" key={w.id} aria-current={w.id === current || undefined} onClick={() => choose(w)}>
          <span>
            <b>{w.name}</b>
            <small>{w.organization}</small>
          </span>
          {w.id === current && <Tag>Open now</Tag>}
        </button>
      ))}
    </section>
  )
}

const ROLE: Record<string, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' }
function AppList({ apps, projects, go }: { apps: Json[]; projects: Json; go: Props['go'] }) {
  if (!apps.length)
    return (
      <Empty>
        No apps yet. <button className="link" onClick={() => go({ screen: 'templates' })}>Choose a template</button> or ask {hostName} to build one.
      </Empty>
    )
  return (
    <div className="cards">
      {apps.map((a) => (
        <button className="card" key={a.id} aria-label={'Open ' + a.name} onClick={() => go({ screen: 'app', appId: a.id })}>
          <b>{a.name}</b>
          <small>{[projects[a.id], ROLE[a.role] ?? a.role].filter(Boolean).join(' · ')}</small>
        </button>
      ))}
    </div>
  )
}
export function Home({ v, go, only }: Props & { only?: 'apps' }) {
  const w = v.workspace!
  const { data, error, reload } = useLoad(
    () => Promise.all([request(w, 'assistant_apps'), request(w, 'assistant_access'), request(w, 'list_waiting_reviews'), request(w, 'read_workspace_activity', { limit: 1 })]),
    [w],
  )
  if (error) return <Problem error={error} retry={reload} />
  if (!data) return <Loading />
  const [{ apps }, access, waiting, activity] = data
  const names = Object.fromEntries((activity.projects ?? []).map((p: Json) => [p.id, p.name]))
  const projects = Object.fromEntries(Object.entries(access.apps as Json).map(([id, a]) => [id, names[a.projectId]]))
  const reviews = waiting.result as Json[]
  if (only)
    return (
      <section>
        <h1>Apps</h1>
        <AppList apps={apps} projects={projects} go={go} />
      </section>
    )
  return (
    <section>
      <h1>Home</h1>
      {reviews.length > 0 && (
        <button className="row attention" onClick={() => go({ screen: 'reviews' })}>
          <span>
            <b>{reviews.length === 1 ? '1 change is waiting for you' : reviews.length + ' changes are waiting for you'}</b>
            <small>{reviews[0].title}</small>
          </span>
          <Tag>Review</Tag>
        </button>
      )}
      <h2>Apps</h2>
      <AppList apps={apps} projects={projects} go={go} />
      <h2>What {hostName} can do here</h2>
      <div className="row plain">
        <span>
          Records · <b>{LEVEL[access.assistant?.data] ?? 'Not set'}</b>
          <small>App design · {LEVEL[access.assistant?.apps] ?? 'Not set'}</small>
        </span>
        <button onClick={() => openLink('/?tab=access-control&workspaceId=' + w)}>Change on website</button>
      </div>
    </section>
  )
}

// A review belongs to the assistant that prepared it. One from elsewhere opens on the website.
const mine = (p: Json) => p.assistant === hostName.toLowerCase() && p.approveWhere !== 'website'
export function Reviews({ v, go }: Props) {
  const w = v.workspace!
  const { data, error, reload } = useLoad(() => request(w, 'list_waiting_reviews'), [w])
  if (error) return <Problem error={error} retry={reload} />
  if (!data) return <Loading />
  return (
    <section>
      <h1>Reviews</h1>
      <p className="quiet">Changes an assistant prepared for you. Nothing here has happened yet.</p>
      {data.result.map((p: Json) => (
        <button key={p.reviewId} className="row" onClick={() => (mine(p) ? go({ screen: 'reviews', previewId: p.reviewId }) : openLink(websiteUrl({ workspace: w, screen: 'reviews', previewId: p.reviewId })))}>
          <span>
            <b>{p.title}</b>
            <small>Expires {when(p.expiresAt)}</small>
          </span>
          <Tag>{mine(p) ? 'Review' : 'On website'}</Tag>
        </button>
      ))}
      {!data.result.length && <Empty>Nothing is waiting for you.</Empty>}
    </section>
  )
}

const EFFECT: Record<string, string> = { read: 'Reads', write: 'Changes data', unknown: 'Effect unknown' }
export function Connectors({ v }: Props) {
  const w = v.workspace!
  const { data, error, reload } = useLoad(() => request(w, 'list_connectors'), [w])
  if (error) return <Problem error={error} retry={reload} />
  if (!data) return <Loading />
  return (
    <section>
      <h1>Connectors</h1>
      <p className="quiet">Services your team connected on the website. Keep passwords and keys out of the conversation.</p>
      {data.connections.map((c: Json) => (
        <article key={c.id}>
          <b>{c.name}</b> <Tag>{c.enabled === false ? 'Off' : c.credentialStatus === 'missing' ? 'Needs a credential' : 'Ready'}</Tag>
          {c.description && <p>{c.description}</p>}
          <ul className="plain">
            {c.operations.map((o: Json) => (
              <li key={o.id}>
                {o.name} <small className="inline">{EFFECT[o.effect] ?? o.effect}</small>
              </li>
            ))}
          </ul>
        </article>
      ))}
      {!data.connections.length && <Empty>No services are connected for you.</Empty>}
      <button onClick={() => openLink(websiteUrl({ workspace: w, screen: 'connectors' }))}>Manage on website</button>
    </section>
  )
}

const KINDS = { all: 'Everything', data: 'Records', configuration: 'Apps and tables', access: 'Access', deletion: 'Archived' }
export function Activity({ v, go }: Props) {
  const w = v.workspace!,
    filters = v.activity ?? {}
  const [text, setText] = useState(filters.query ?? '')
  const { data, error, reload } = useLoad(() => request(w, 'read_workspace_activity', { limit: 25, ...filters }), [w, JSON.stringify(filters)])
  const set = (next: Json) => go({ screen: 'activity', activity: { ...filters, offset: undefined, before: undefined, ...next } })
  return (
    <section>
      <h1>Activity</h1>
      <form
        className="bar"
        onSubmit={(e) => {
          e.preventDefault()
          set({ query: text.trim() || undefined })
        }}
      >
        <input type="search" aria-label="Search activity" placeholder="Search activity" value={text} onChange={(e) => setText(e.target.value)} />
        <button>Search</button>
      </form>
      <div className="chips" role="group" aria-label="Kind of activity">
        {Object.entries(KINDS).map(([k, label]) => (
          <button key={k} aria-pressed={(filters.category ?? 'all') === k} onClick={() => set({ category: k })}>
            {label}
          </button>
        ))}
      </div>
      {(filters.resourceId || filters.appId || filters.actorId) && <Back go={() => go({ screen: 'activity' })}>All activity</Back>}
      <Problem error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data?.rows.map((r: Json) => (
        <LogCard
          key={r.id}
          event={r}
          project={data.projects?.find((p: Json) => p.id === r.project_id)?.name}
          call={(args) => request(w, 'read_workspace_activity', args)}
          onFilter={() => set({ resourceId: r.resource_id })}
        />
      ))}
      {data && !data.rows.length && <Empty>No activity matches.</Empty>}
      {data && (
        <div className="pages">
          {filters.offset > 0 && <button onClick={() => set({ offset: Math.max(0, filters.offset - 25), before: filters.before })}>Newer</button>}
          {data.nextOffset != null && <button onClick={() => set({ offset: data.nextOffset, before: data.before })}>Older</button>}
        </div>
      )}
    </section>
  )
}
