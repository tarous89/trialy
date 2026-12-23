// The panel inside the conversation. It shows one screen of one workspace at a time and asks
// the server through the private tool only. A change needs a person's press on its review.
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Review } from '../web/AssistantReview.js'
import { approve, bridge, openLink, request, tellConversation, useLoad, websiteUrl, type Json, type View } from './client.js'
import { Boundary, Empty, Loading, Problem } from './parts.js'
import { Activity, Connectors, Home, Reviews, Workspaces } from './Home.js'
import { AppScreen } from './AppScreen.js'
import { Templates } from './Templates.js'
import { Database } from './Database.js'
import { Documents } from './Documents.js'
import { Exchange } from './Exchange.js'

const SCREENS: Record<string, string> = {
  home: 'Home',
  apps: 'Apps',
  templates: 'Templates',
  database: 'Database',
  documents: 'Documents',
  exchange: 'Exchange',
  activity: 'Activity',
  connectors: 'Connectors',
  reviews: 'Reviews',
}
const tab = (v: View) => (v.screen === 'app' ? 'apps' : v.screen)

// What the server names a review, in the terms of the panel's own state.
function fromServer(view: Json | undefined): View {
  const v: View = { screen: 'home', ...view }
  if (v.screen === 'review') return { ...v, screen: 'reviews' }
  if (v.screen === 'sharing' || v.screen === 'connector') return { ...v, screen: 'reviews', review: v.screen }
  return v
}

const SAVED: Record<string, string> = { publish_app: 'App published', install_app: 'App installed', archive_component: 'App archived', invoke: 'Request sent', sharing: 'Sharing link created', send_exchange_email: 'Emails queued' }
/** The review drawer: one prepared change, exactly as it will be applied. */
function Drawer({ v, go }: { v: View; go: (v: Json) => void }) {
  const w = v.workspace!
  const service = v.review as 'sharing' | 'connector' | undefined
  const { data, error } = useLoad<Json>(async () => {
    if (service === 'sharing') return { ...(await request(w, 'read_app_service_review', { reviewId: v.reviewId })), kind: 'sharing' }
    if (service === 'connector') return { ...(await request(w, 'read_connector_review', { reviewId: v.reviewId })), id: v.reviewId }
    return request(w, 'read_panel_preview', { previewId: v.previewId })
  }, [w, v.previewId, v.reviewId])
  const [problem, setProblem] = useState<any>()
  const close = () => go({ screen: 'reviews' })
  async function confirm(op: string, input: Json) {
    setProblem(undefined)
    try {
      const receipt = await approve(w, op, input)
      const kind = data!.kind
      go({
        screen: 'done',
        title: receipt.status === 'applying' ? 'Applying change in the background' : (SAVED[kind] ?? 'Change saved'),
        name: data!.shown?.name ?? data!.operation?.name,
        appId: kind === 'publish_app' || kind === 'install_app' ? (receipt.appId ?? data!.operation?.appId) : undefined,
        link: kind === 'sharing' ? receipt.url : undefined,
      })
    } catch (e) {
      setProblem(e)
    }
  }
  async function decline() {
    try {
      await request(w, 'decline_waiting_review', { source: 'workspace', reviewId: v.previewId })
      close()
    } catch (e) {
      setProblem(e)
    }
  }
  const op = data?.operation
  return (
    <aside className="drawer" aria-label="Review">
      <div className="bar">
        <span className="quiet">Nothing has changed yet.</span>
        <button aria-label="Close review" onClick={close}>
          Close
        </button>
      </div>
      {error && <Problem error={error.code === 'not_found' ? { message: 'This review was approved, declined or expired. Ask for a new one if you still need it.' } : error} />}
      <Problem error={problem} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <Review panel preview={data} approve={confirm} open={openLink} draftUrl={v.url} />
          <div className="actions">
            {data.kind === 'install_app' && (
              <button
                onClick={() =>
                  go({
                    screen: 'templates',
                    templateId: op.templateId,
                    step: 'install',
                    teamRole: op.teamRole,
                    links: Object.fromEntries(op.links.filter((l: Json) => l.tableId).map((l: Json) => [l.role, l.tableId])),
                  })
                }
              >
                Change access or tables
              </button>
            )}
            {!service && data.family === 'workspace' && <button onClick={decline}>Decline</button>}
          </div>
        </>
      )}
    </aside>
  )
}

function Done({ v, go }: { v: View; go: (v: Json) => void }) {
  return (
    <section role="status">
      <h1>{v.title}</h1>
      {v.text && <p>{v.text}</p>}
      {v.link && (
        <label>
          Share link <input readOnly value={v.link} onFocus={(e) => e.target.select()} />
        </label>
      )}
      <div className="actions">
        {v.appId && (
          <button className="primary" onClick={() => go({ screen: 'app', appId: v.appId })}>
            Open {v.name ?? 'the app'}
          </button>
        )}
        <button onClick={() => go({ screen: 'apps' })}>View apps</button>
      </div>
    </section>
  )
}

function Panel({ first }: { first: View & { problem?: Json } }) {
  const [v, setView] = useState<View>(first),
    [spaces, setSpaces] = useState<Json[]>(),
    [problem, setProblem] = useState<any>(first.problem),
    [busy, setBusy] = useState(false),
    [menu, setMenu] = useState(false),
    [mode, setMode] = useState(() => bridge.getHostContext())
  const main = useRef<HTMLElement>(null)
  const space = spaces?.find((w) => w.id === v.workspace)
  useEffect(() => {
    bridge.onhostcontextchanged = () => setMode({ ...bridge.getHostContext() })
    request('', 'list_workspaces').then(
      (r) => setSpaces(r.workspaces),
      (e) => setProblem((p: any) => p ?? e),
    )
  }, [])
  useEffect(() => {
    if (mode?.theme) document.documentElement.style.colorScheme = mode.theme
  }, [mode?.theme])
  // A screen keeps its workspace. Leaving a workspace leaves everything that belonged to it.
  const go = (next: Json) => {
    const place: View = { workspace: v.workspace, screen: 'home', ...next }
    setProblem(undefined)
    setMenu(false)
    setView(place)
    const to = spaces?.find((w) => w.id === place.workspace)
    if (to) tellConversation(place, to.name)
    main.current?.focus({ preventScroll: true })
  }
  async function create() {
    setBusy(true)
    try {
      const { workspaces } = await request('', 'initialize_account')
      setSpaces((await request('', 'list_workspaces')).workspaces)
      go({ workspace: workspaces[0].id })
    } catch (e) {
      setProblem(e)
    } finally {
      setBusy(false)
    }
  }
  const choosing = !v.workspace || v.screen === 'workspaces'
  const reviewing = v.screen === 'reviews' && (v.previewId || v.reviewId)
  const props = { v, go }
  const screen = () => {
    switch (v.screen) {
      case 'app':
        return <AppScreen key={v.appId + (v.draft ?? '')} {...props} />
      case 'apps':
        return <Home {...props} only="apps" />
      case 'templates':
        return <Templates {...props} />
      case 'database':
        return <Database {...props} />
      case 'documents':
        return <Documents {...props} />
      case 'exchange':
        return <Exchange {...props} />
      case 'activity':
        return <Activity {...props} />
      case 'connectors':
        return <Connectors {...props} />
      case 'reviews':
        return <Reviews key={v.previewId ? 'open' : 'list'} {...props} />
      case 'done':
        return <Done {...props} />
      case 'website':
        return (
          <section>
            <h1>Review on the website</h1>
            <p>Changes to other people's access are approved on the website. Nothing has changed yet.</p>
            <button className="primary" onClick={() => openLink(v.url)}>
              Review on website
            </button>
          </section>
        )
      default:
        return <Home {...props} />
    }
  }
  const expand = mode?.availableDisplayModes?.includes('fullscreen') && mode.displayMode !== 'fullscreen'
  return (
    <div className="panel">
      <header className="top">
        <div>
          <strong>TrialAgents</strong>
          {space && (
            <button className="link" aria-label={'Workspace ' + space.name + (spaces!.length > 1 ? '. Switch workspace' : '')} disabled={spaces!.length < 2} onClick={() => go({ screen: 'workspaces' })}>
              {space.name}
              {spaces!.length > 1 && ' · Switch'}
            </button>
          )}
        </div>
        <div className="actions">
          {v.workspace && (
            <button className="menu" aria-expanded={menu} aria-controls="screens" onClick={() => setMenu(!menu)}>
              Menu
            </button>
          )}
          {expand && <button onClick={() => void bridge.requestDisplayMode({ mode: 'fullscreen' }).catch(() => {})}>Expand</button>}
          {v.workspace && <button onClick={() => openLink(websiteUrl(v))}>Open app</button>}
        </div>
      </header>
      <div className={'body' + (reviewing ? ' reviewing' : '')}>
        {v.workspace && (
          <nav id="screens" aria-label="Screens" className={menu ? 'open' : ''}>
            {Object.entries(SCREENS).map(([id, label]) => (
              <button key={id} aria-current={tab(v) === id ? 'page' : undefined} onClick={() => go({ screen: id })}>
                {label}
              </button>
            ))}
          </nav>
        )}
        <main ref={main} tabIndex={-1}>
          <Problem error={problem} />
          {choosing ? spaces ? <Workspaces workspaces={spaces} current={v.workspace} busy={busy} create={create} choose={(w) => go({ workspace: w.id })} /> : !problem && <Loading /> : <Boundary key={v.workspace + v.screen}>{screen()}</Boundary>}
        </main>
        {reviewing && (
          <Boundary key={v.previewId ?? v.reviewId}>
            <Drawer {...props} />
          </Boundary>
        )}
      </div>
    </div>
  )
}

const root = createRoot(document.getElementById('root')!)
let shown = 0
bridge.ontoolresult = (r) => {
  const data = r.structuredContent as Json
  const view = fromServer(r._meta?.view as Json)
  root.render(<Panel key={++shown} first={{ ...view, ...(r.isError && { problem: data }) }} />)
}
bridge.ontoolcancelled = () => root.render(<Empty>The request was cancelled. Nothing has changed.</Empty>)
bridge.connect().catch(() => root.render(<p role="alert">Open TrialAgents again to reconnect.</p>))
