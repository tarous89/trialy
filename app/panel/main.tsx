import React, { useEffect, useState, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@modelcontextprotocol/ext-apps'
import { EmbeddedAppNavigation } from '../../src/embed/AppNavigation.js'
import { Review } from '../web/AssistantReview.js'
import { Standard } from '../web/Standard.js'
import { Compat } from '../web/Compat.js'

declare const COMPRESSED_FRAME: string
type Json = Record<string, any>
const bridge = new App(
  { name: 'TrialAgents Platform', version: '0.1.0' },
  { availableDisplayModes: ['inline', 'fullscreen'] },
  { autoResize: true },
)
const origin = 'https://platform.trialagents.com'
function open(url: string) {
  if (new URL(url).origin === origin) void bridge.openLink({ url })
}
function request(workspace: string, op: 'begin_approval', input: Json): Promise<string>
function request(workspace: string, op: string, input?: Json, approvalToken?: string): Promise<Json>
async function request(workspace: string, op: string, input: Json = {}, approvalToken?: string) {
  const result = await bridge.callServerTool({
    name: 'platform_workspace_request',
    arguments: { workspace, op, input, approvalToken, requestId: crypto.randomUUID() },
  })
  const data = result.structuredContent as Json
  if (result.isError)
    throw Object.assign(new Error(data?.message ?? 'Request failed'), { accountUrl: data?.accountUrl })
  if (op === 'begin_approval') {
    const token = result._meta?.approvalToken
    if (typeof token !== 'string') throw Error('Open the review again to approve this change.')
    return token
  }
  return data
}
const screens = ['home', 'apps', 'templates', 'database', 'documents', 'connectors', 'exchange', 'reviews', 'activity']
const title = (s: string) => s[0].toUpperCase() + s.slice(1)
async function load(v: Json) {
  const { workspace: w, screen, previewId, reviewId, appId, draft } = v
  switch (screen) {
    case 'review':
      return request(w, 'read_panel_preview', { previewId })
    case 'sharing':
      return request(w, 'read_app_service_review', { reviewId })
    case 'connector':
      return { ...(await request(w, 'read_connector_review', { reviewId })), id: reviewId }
    case 'app':
      return request(w, 'open_panel_app', { appId, draft })
    case 'documents':
      return request(w, 'documents', { action: 'list' })
    case 'document':
      return request(w, 'documents', { action: 'text', versionId: v.versionId })
    case 'database':
      return request(w, 'describe_schema')
    case 'records':
      return request(w, 'query_records', { table: v.table, count: true, limit: 25, offset: v.offset ?? 0 })
    case 'connectors':
      return request(w, 'list_connectors')
    case 'templates':
      return request(w, 'list_app_templates')
    case 'exchange':
      return request(w, 'list_exchanges')
    case 'activity':
      return request(w, 'read_workspace_activity')
    case 'reviews':
      return request(w, 'list_waiting_reviews')
    case 'apps':
    case 'home':
      return request(w, 'assistant_apps')
    default:
      return {}
  }
}
async function documentForFrame() {
  const bytes = Uint8Array.from(atob(COMPRESSED_FRAME), (x) => x.charCodeAt(0))
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}
function AppScreen({ v, app }: { v: Json; app: Json }) {
  const [frame, setFrame] = useState('')
  const sdk = useCallback(
    async (method: string, ...args: any[]) => {
      const response = await request(v.workspace, 'native_call', {
        appId: v.appId,
        versionId: app.versionId,
        method,
        args,
      })
      return response.value
    },
    [v, app],
  )
  const host = useCallback(async () => {
    throw Error('Use the website for this action.')
  }, [])
  useEffect(() => {
    if (app.manifest?.runtime === 'compat-v2') void documentForFrame().then(setFrame)
  }, [app])
  if (app.websiteOnly)
    return (
      <>
        <h2>{app.name}</h2>
        <p>This app opens on the website</p>
        <button onClick={() => open(app.url)}>Open app on website</button>
      </>
    )
  return (
    <EmbeddedAppNavigation
      appId={v.appId}
      workspaceId={v.workspace}
      source="component"
      route={{ path: '/' }}
      origin={origin}
      openLink={open}
    >
      <h2>{app.name}</h2>
      {app.manifest.runtime === 'standard' ? (
        <Standard content={app.content} sdk={sdk} />
      ) : frame ? (
        <Compat app={app} sdk={sdk} host={host} frameDocument={frame} />
      ) : (
        <p>Opening app…</p>
      )}
      <button onClick={() => open(origin + '/apps/' + v.appId + '?workspaceId=' + v.workspace)}>Open on website</button>
    </EmbeddedAppNavigation>
  )
}
function Workspace({ v, go }: { v: Json; go: (v: Json) => void }) {
  const [data, set] = useState<Json>(),
    [error, notice] = useState<any>(),
    [done, saved] = useState(''),
    [link, setLink] = useState(''),
    [busy, wait] = useState(false)
  const { workspace: w, screen } = v
  useEffect(() => {
    let active = true
    if (v.problem) notice(v.problem)
    else if (w)
      load(v)
        .then((d) => {
          if (active) set(d)
        })
        .catch((e) => {
          if (active) notice(e)
        })
    return () => {
      active = false
    }
  }, [v])
  const next = (screen: string, args: Json = {}) => go({ workspace: w, screen, ...args })
  const approve = async (op: string, input: Json) => {
    notice(undefined)
    try {
      const token = await request(w, 'begin_approval', { op, input })
      const receipt = await request(w, op, input, token)
      if(receipt.status==='applying'){
        saved('Applying change in the background')
        return
      }
      if (receipt.url && op === 'confirm_app_service_review') setLink(receipt.url)
      saved(
        data?.kind === 'publish_app'
          ? 'App published'
          : data?.kind === 'install_app'
            ? 'App installed'
            : data?.kind === 'invoke'
              ? 'Request approved'
              : 'Change saved',
      )
    } catch (e) {
      notice(e)
    }
  }
  const choose = async () => {
    wait(true)
    try {
      const { workspaces } = await request('', 'initialize_account')
      go({ workspace: workspaces[0].id, screen: 'home' })
    } catch (e) {
      notice(e)
    } finally {
      wait(false)
    }
  }
  const install = async (templateId: string) => {
    wait(true)
    try {
      const p = await request(w, 'prepare_workspace_change', { operation: { kind: 'install_app', templateId } })
      next('review', { previewId: p.id })
    } catch (e) {
      notice(e)
    } finally {
      wait(false)
    }
  }
  const rows: Json[] = data?.rows ?? []
  return (
    <>
      {error && (
        <section role="alert">
          <p>{error.message}</p>
          {error.accountUrl && <button onClick={() => open(error.accountUrl)}>Open account settings</button>}
        </section>
      )}
      {done ? (
        <section role="status">
          <h2>{done}</h2>
          {link && (
            <label>
              Share link <input readOnly value={link} onFocus={(e) => e.target.select()} />
            </label>
          )}
          <button onClick={() => next('apps')}>View apps</button>
        </section>
      ) : !w ? (
        <button disabled={busy} onClick={choose}>
          Create workspace
        </button>
      ) : !data ? (
        !error && <p>Loading…</p>
      ) : screen === 'website' ? (
        <button onClick={() => open(v.url)}>Review on website</button>
      ) : screen === 'review' || screen === 'connector' || screen === 'sharing' ? (
        <Review panel preview={data} approve={approve} open={open} draftUrl={v.url} />
      ) : screen === 'app' ? (
        <AppScreen v={v} app={data} />
      ) : screen === 'records' ? (
        <>
          <h2>{v.label}</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {v.keys.map((k: string) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    {v.keys.map((k: string) => (
                      <td key={k}>{String(r.data[k] ?? '')}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button disabled={!v.offset} onClick={() => go({ ...v, offset: v.offset - 25 })}>
            Previous
          </button>
          <button
            disabled={(v.offset ?? 0) + 25 >= data.total}
            onClick={() => go({ ...v, offset: (v.offset ?? 0) + 25 })}
          >
            Next
          </button>
        </>
      ) : screen === 'document' ? (
        <pre>{data.text}</pre>
      ) : (
        <>
          {screen === 'home' && (
            <div className="tiles">
              {screens.slice(2).map((s) => (
                <button key={s} onClick={() => next(s)}>
                  {title(s)}
                </button>
              ))}
            </div>
          )}
          <h2>{screen === 'home' ? 'Apps' : title(screen)}</h2>
          {(data.apps && ['home', 'apps'].includes(screen) ? data.apps : []).map((a: Json) => (
            <button className="row" key={a.id} onClick={() => next('app', { appId: a.id })}>
              {a.name}
              <small>{a.role}</small>
            </button>
          ))}
          {data.templates?.map((t: Json) => (
            <article key={t.id}>
              <b>{t.name}</b>
              <p>{t.description}</p>
              <button disabled={busy} onClick={() => install(t.id)}>
                Review installation
              </button>
            </article>
          ))}
          {data.tables?.map((t: Json) => (
            <button
              className="row"
              key={t.id}
              onClick={() => next('records', { label: t.label, table: t.id, keys: t.columns.map((f: Json) => f.key) })}
            >
              {t.label}
              <small>{t.columns.length} fields</small>
            </button>
          ))}
          {data.documents?.map((d: Json) => (
            <button className="row" key={d.versionId} onClick={() => next('document', { versionId: d.versionId })}>
              {d.name ?? d.filename}
            </button>
          ))}
          {data.connections?.map((a: Json) => (
            <article key={a.id}>
              <b>{a.name}</b>
              <p>{a.operations.map((o: Json) => o.name).join(' · ')}</p>
            </article>
          ))}
          {data.groups?.map((a: Json) => (
            <article key={a.id}>
              <b>{a.name ?? a.title}</b>
              <p>{a.kind}</p>
            </article>
          ))}
          {screen === 'activity' &&
            rows.map((r, n) => (
              <article key={n}>
                {r.description ?? r.action}
                <small>
                  {r.actor_name} · {r.at}
                </small>
              </article>
            ))}
          {screen === 'reviews' &&
            data.result?.map((p: Json) => (
              <button key={p.reviewId} className="row" onClick={() => next('review', { previewId: p.reviewId })}>
                {p.title}
              </button>
            ))}
          {!(
            data.templates ??
            data.tables ??
            data.documents ??
            data.connections ??
            data.groups ??
            data.rows ??
            data.result ??
            data.apps
          )?.length && <p>No {screen === 'home' ? 'apps' : screen} to show.</p>}
        </>
      )}
    </>
  )
}
let version = 0
const root = createRoot(document.getElementById('root')!)
function draw(v: Json) {
  root.render(
    <main>
      <header>
        <strong>TrialAgents</strong>
        <nav>
          <select
            aria-label="Screen"
            value={screens.includes(v.screen) ? v.screen : 'other'}
            onChange={(e) => draw({ workspace: v.workspace, screen: e.target.value })}
          >
            {!screens.includes(v.screen) && (
              <option value="other" disabled>
                {title(v.screen)}
              </option>
            )}
            {screens.map((s) => (
              <option key={s} value={s}>
                {title(s)}
              </option>
            ))}
          </select>
          <button onClick={() => void bridge.requestDisplayMode({ mode: 'fullscreen' }).catch(() => {})}>Expand</button>
        </nav>
      </header>
      <Workspace key={++version} v={v} go={draw} />
    </main>,
  )
}
bridge.ontoolresult = (r) => {
  const data = r.structuredContent as Json
  const view = r._meta?.view as Json
  draw({ ...view, screen: view?.screen ?? 'home', problem: r.isError ? data : undefined })
}
bridge.connect().catch(() => root.render(<p role="alert">Open TrialAgents again to reconnect.</p>))
